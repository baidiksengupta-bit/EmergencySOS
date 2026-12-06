import hashlib
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_current_user, get_current_user_optional
from app.core.security import get_password_hash, verify_password, create_access_token
from app.models.user import User
from app.schemas.user import (
    DeviceProfileUpsert,
    Token,
    UserLogin,
    UserRegister,
    UserResponse,
    UserUpdate,
)

router = APIRouter()
profile_router = APIRouter()


def _normalize_device_id(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    cleaned = raw.strip()
    return cleaned if cleaned else None


def _unique_device_placeholders(db: Session, clean_device_id: str) -> tuple[str, str]:
    digest = hashlib.sha256(clean_device_id.encode("utf-8")).hexdigest()[:12]
    email_candidate = f"device-{digest}@emergencysos.local"
    phone_candidate = f"+99{int(digest[:10], 16) % 10**10:010d}"

    suffix = 1
    while db.query(User).filter(User.email == email_candidate).first():
        email_candidate = f"device-{digest}-{suffix}@emergencysos.local"
        suffix += 1

    suffix = 1
    while db.query(User).filter(User.phone_number == phone_candidate).first():
        phone_candidate = f"+99{(int(digest[:10], 16) + suffix) % 10**10:010d}"
        suffix += 1

    return email_candidate, phone_candidate


def get_or_create_device_user(
    db: Session,
    device_id: str,
    full_name: Optional[str] = None,
    phone_number: Optional[str] = None,
    email: Optional[str] = None,
    blood_group: Optional[str] = None,
    allergies: Optional[str] = None,
    medical_notes: Optional[str] = None,
    emergency_pin: Optional[str] = None,
) -> User:
    """
    Finds or creates an isolated User profile row strictly bound to `device_id`.
    Never falls back to or reads legacy rows where `device_id IS NULL`.
    """
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id is required.",
        )

    user = db.query(User).filter(User.device_id == clean_device_id).first()
    if not user:
        fallback_email, fallback_phone = _unique_device_placeholders(db, clean_device_id)

        resolved_email = fallback_email
        if email and email.strip():
            candidate_email = email.strip()
            if not db.query(User).filter(User.email == candidate_email).first():
                resolved_email = candidate_email

        resolved_phone = fallback_phone
        if phone_number and phone_number.strip():
            candidate_phone = phone_number.strip()
            if not db.query(User).filter(User.phone_number == candidate_phone).first():
                resolved_phone = candidate_phone

        user = User(
            device_id=clean_device_id,
            full_name=(full_name or "").strip(),
            phone_number=resolved_phone,
            email=resolved_email,
            hashed_password=get_password_hash(f"device-auth-{clean_device_id}"),
            blood_group=blood_group.strip() if blood_group and blood_group.strip() else None,
            allergies=allergies.strip() if allergies is not None else None,
            medical_notes=medical_notes.strip() if medical_notes is not None else None,
            emergency_pin=emergency_pin.strip() if emergency_pin and emergency_pin.strip() else "1234",
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        return user

    # Update fields on existing device-bound user row
    if full_name is not None:
        user.full_name = full_name.strip()
    if phone_number is not None:
        cleaned_phone = phone_number.strip()
        if cleaned_phone:
            existing_phone_owner = (
                db.query(User)
                .filter(User.phone_number == cleaned_phone, User.id != user.id)
                .first()
            )
            if not existing_phone_owner:
                user.phone_number = cleaned_phone
    if email is not None:
        cleaned_email = email.strip()
        if cleaned_email:
            existing_email_owner = (
                db.query(User)
                .filter(User.email == cleaned_email, User.id != user.id)
                .first()
            )
            if not existing_email_owner:
                user.email = cleaned_email
    if blood_group is not None:
        user.blood_group = blood_group.strip()
    if allergies is not None:
        user.allergies = allergies.strip()
    if medical_notes is not None:
        user.medical_notes = medical_notes.strip()
    if emergency_pin is not None:
        user.emergency_pin = emergency_pin.strip()

    db.commit()
    db.refresh(user)
    return user


# ==============================================================================
# Device-Isolated /profile Endpoints (mounted at /profile and /api/v1/profile)
# ==============================================================================

@profile_router.get(
    "",
    response_model=UserResponse,
    summary="Fetch device user profile strictly by device_id",
)
@profile_router.get(
    "/",
    response_model=UserResponse,
    include_in_schema=False,
)
def get_device_profile(
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter is required.",
        )

    user = db.query(User).filter(User.device_id == clean_device_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Profile not found for this device.",
        )
    return user


@profile_router.post(
    "",
    response_model=UserResponse,
    summary="Create or update device user profile strictly by device_id",
)
@profile_router.post(
    "/",
    response_model=UserResponse,
    include_in_schema=False,
)
@profile_router.put(
    "",
    response_model=UserResponse,
    summary="Upsert device user profile strictly by device_id",
)
@profile_router.put(
    "/",
    response_model=UserResponse,
    include_in_schema=False,
)
@profile_router.patch(
    "",
    response_model=UserResponse,
    include_in_schema=False,
)
def upsert_device_profile(
    profile_in: DeviceProfileUpsert,
    device_id: Optional[str] = Query(None, description="Unique device UUID v4"),
    db: Session = Depends(get_db),
):
    resolved_device_id = _normalize_device_id(profile_in.device_id or device_id)
    if not resolved_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id is required in body or query parameter.",
        )

    return get_or_create_device_user(
        db=db,
        device_id=resolved_device_id,
        full_name=profile_in.full_name,
        phone_number=profile_in.phone_number,
        email=profile_in.email,
        blood_group=profile_in.blood_group,
        allergies=profile_in.allergies,
        medical_notes=profile_in.medical_notes,
        emergency_pin=profile_in.emergency_pin,
    )


# ==============================================================================
# /api/v1/auth Endpoints
# ==============================================================================

@router.post(
    "/register",
    response_model=Token,
    status_code=status.HTTP_201_CREATED,
    summary="Register new emergency user",
    description="Registers a user profile, hashes password securely, and returns an access token.",
)
def register(user_in: UserRegister, db: Session = Depends(get_db)):
    existing_email = db.query(User).filter(User.email == user_in.email).first()
    if existing_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email address already exists.",
        )

    existing_phone = db.query(User).filter(User.phone_number == user_in.phone_number).first()
    if existing_phone:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this phone number already exists.",
        )

    hashed_pwd = get_password_hash(user_in.password)

    user = User(
        full_name=user_in.full_name,
        phone_number=user_in.phone_number,
        email=user_in.email,
        hashed_password=hashed_pwd,
        blood_group=user_in.blood_group,
        allergies=user_in.allergies,
        medical_notes=user_in.medical_notes,
        emergency_pin=user_in.emergency_pin,
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    access_token = create_access_token(
        subject=user.id,
        extra_claims={
            "email": user.email,
            "phone_number": user.phone_number,
            "full_name": user.full_name,
        },
    )

    return Token(
        access_token=access_token,
        token_type="bearer",
        user=UserResponse.model_validate(user),
    )


@router.post(
    "/login",
    response_model=Token,
    summary="Authenticate user and obtain JWT token",
    description="Logs in with email or phone number and password.",
)
def login(login_in: UserLogin, db: Session = Depends(get_db)):
    user = (
        db.query(User)
        .filter(
            (User.email == login_in.identifier)
            | (User.phone_number == login_in.identifier)
        )
        .first()
    )

    if not user or not verify_password(login_in.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email/phone or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User account is deactivated.",
        )

    access_token = create_access_token(
        subject=user.id,
        extra_claims={
            "email": user.email,
            "phone_number": user.phone_number,
            "full_name": user.full_name,
        },
    )

    return Token(
        access_token=access_token,
        token_type="bearer",
        user=UserResponse.model_validate(user),
    )


@router.get(
    "/me",
    response_model=UserResponse,
    summary="Get current user profile",
    description="Returns the profile details of the authenticated bearer token holder.",
)
def get_current_user_profile(current_user: User = Depends(get_current_user)):
    return current_user


@router.patch(
    "/me",
    response_model=UserResponse,
    summary="Update user emergency profile",
    description="Updates full name, phone number, blood group, allergies, and medical notes isolated by device_id or bearer token.",
)
@router.put(
    "/me",
    response_model=UserResponse,
    include_in_schema=False,
)
def update_user_profile(
    profile_in: UserUpdate,
    device_id: Optional[str] = Query(None, description="Unique device UUID v4 for isolated profile storage"),
    user_id: Optional[int] = Query(None, description="Legacy authenticated user_id override"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    resolved_device_id = _normalize_device_id(profile_in.device_id or device_id)
    if resolved_device_id:
        return get_or_create_device_user(
            db=db,
            device_id=resolved_device_id,
            full_name=profile_in.full_name,
            phone_number=profile_in.phone_number,
            email=profile_in.email,
            blood_group=profile_in.blood_group,
            allergies=profile_in.allergies,
            medical_notes=profile_in.medical_notes,
            emergency_pin=profile_in.emergency_pin,
        )

    target_user = current_user
    if not target_user and user_id is not None:
        target_user = db.query(User).filter(User.id == user_id).first()

    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authentication token or device_id is required to update profile.",
        )

    if profile_in.full_name is not None:
        target_user.full_name = profile_in.full_name.strip()
    if profile_in.phone_number is not None:
        cleaned_phone = profile_in.phone_number.strip()
        existing_phone_owner = (
            db.query(User)
            .filter(User.phone_number == cleaned_phone, User.id != target_user.id)
            .first()
        )
        if not existing_phone_owner and cleaned_phone:
            target_user.phone_number = cleaned_phone
    if profile_in.blood_group is not None:
        target_user.blood_group = profile_in.blood_group.strip()
    if profile_in.allergies is not None:
        target_user.allergies = profile_in.allergies.strip()
    if profile_in.medical_notes is not None:
        target_user.medical_notes = profile_in.medical_notes.strip()
    if profile_in.emergency_pin is not None:
        target_user.emergency_pin = profile_in.emergency_pin.strip()

    db.commit()
    db.refresh(target_user)
    return target_user
