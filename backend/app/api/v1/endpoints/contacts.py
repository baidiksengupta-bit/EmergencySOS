from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_current_user_optional
from app.api.v1.endpoints.auth import _normalize_device_id, get_or_create_device_user
from app.models.emergency_contact import EmergencyContact
from app.models.user import User
from app.schemas.contact import (
    ContactCreate,
    ContactDeleteResponse,
    ContactResponse,
    ContactUpdate,
)

router = APIRouter()
device_contacts_router = APIRouter()


def _create_contact_impl(
    contact_in: ContactCreate,
    current_user: Optional[User],
    db: Session,
    device_id_query: Optional[str] = None,
    require_device_id: bool = False,
) -> EmergencyContact:
    clean_device_id = _normalize_device_id(contact_in.device_id or device_id_query)
    if require_device_id and not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id is required to store an emergency contact.",
        )

    if clean_device_id:
        user = get_or_create_device_user(db=db, device_id=clean_device_id)
    elif current_user:
        user = current_user
    elif contact_in.user_id is not None:
        user = db.query(User).filter(User.id == contact_in.user_id).first()
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"User with ID {contact_in.user_id} not found.",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authentication or device_id must be provided.",
        )

    rel_label = (
        contact_in.relationship_label
        or contact_in.relationship
        or "Family"
    ).strip() or "Family"

    is_prim = bool(
        contact_in.is_primary
        or (contact_in.priority and contact_in.priority.upper() == "PRIMARY")
        or (contact_in.priority_level and contact_in.priority_level.upper() == "PRIMARY")
    )

    clean_email = contact_in.email.strip() if contact_in.email and contact_in.email.strip() else None

    try:
        if is_prim:
            primary_query = db.query(EmergencyContact).filter(EmergencyContact.is_primary == True)
            if clean_device_id:
                primary_query = primary_query.filter(EmergencyContact.device_id == clean_device_id)
            else:
                primary_query = primary_query.filter(EmergencyContact.user_id == user.id)
            primary_query.update({"is_primary": False})

        contact = EmergencyContact(
            user_id=user.id,
            device_id=clean_device_id or user.device_id,
            name=contact_in.name.strip(),
            phone_number=contact_in.phone_number.strip(),
            relationship_label=rel_label,
            email=clean_email,
            is_primary=is_prim,
        )
        db.add(contact)
        db.commit()
        db.refresh(contact)
        return contact
    except Exception as e:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to create emergency contact: {str(e)}",
        )


def _update_contact_impl(
    contact_id: int,
    contact_in: ContactUpdate,
    current_user: Optional[User],
    db: Session,
    device_id_query: Optional[str] = None,
    require_device_id: bool = False,
) -> EmergencyContact:
    clean_device_id = _normalize_device_id(contact_in.device_id or device_id_query)
    if require_device_id and not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id is required to update an emergency contact.",
        )

    query = db.query(EmergencyContact).filter(EmergencyContact.id == contact_id)
    if clean_device_id:
        query = query.filter(EmergencyContact.device_id == clean_device_id)
    elif current_user:
        query = query.filter(EmergencyContact.user_id == current_user.id)
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authentication or device_id is required to update a contact.",
        )

    contact = query.first()
    if not contact:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Emergency contact with ID {contact_id} not found.",
        )

    if contact_in.is_primary is True:
        unset_query = db.query(EmergencyContact).filter(
            EmergencyContact.is_primary == True,
            EmergencyContact.id != contact.id,
        )
        if clean_device_id:
            unset_query = unset_query.filter(EmergencyContact.device_id == clean_device_id)
        else:
            unset_query = unset_query.filter(EmergencyContact.user_id == contact.user_id)
        unset_query.update({"is_primary": False})

    update_dict = contact_in.model_dump(exclude_unset=True)
    update_dict.pop("device_id", None)

    if "relationship" in update_dict and "relationship_label" not in update_dict:
        update_dict["relationship_label"] = update_dict.pop("relationship")
    else:
        update_dict.pop("relationship", None)

    if ("priority" in update_dict or "priority_level" in update_dict) and "is_primary" not in update_dict:
        p = update_dict.pop("priority", None) or update_dict.pop("priority_level", None)
        if p and str(p).upper() == "PRIMARY":
            update_dict["is_primary"] = True
    else:
        update_dict.pop("priority", None)
        update_dict.pop("priority_level", None)

    for field, val in update_dict.items():
        if hasattr(contact, field):
            setattr(contact, field, val)

    db.commit()
    db.refresh(contact)
    return contact


def _delete_contact_impl(
    contact_id: int,
    current_user: Optional[User],
    db: Session,
    device_id_query: Optional[str] = None,
    require_device_id: bool = False,
) -> ContactDeleteResponse:
    clean_device_id = _normalize_device_id(device_id_query)
    if require_device_id and not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter is required to delete an emergency contact.",
        )

    query = db.query(EmergencyContact).filter(EmergencyContact.id == contact_id)
    if clean_device_id:
        query = query.filter(EmergencyContact.device_id == clean_device_id)
    elif current_user:
        query = query.filter(EmergencyContact.user_id == current_user.id)
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authentication or device_id query parameter is required.",
        )

    contact = query.first()
    if not contact:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Emergency contact with ID {contact_id} not found.",
        )

    contact_name = contact.name
    delete_query = db.query(EmergencyContact).filter(EmergencyContact.id == contact_id)
    if clean_device_id:
        delete_query = delete_query.filter(EmergencyContact.device_id == clean_device_id)
    else:
        delete_query = delete_query.filter(EmergencyContact.user_id == current_user.id)

    deleted_count = delete_query.delete(synchronize_session=False)
    db.commit()

    return ContactDeleteResponse(
        status="deleted",
        message=f"Emergency contact '{contact_name}' successfully removed.",
        id=contact_id,
        deleted_count=int(deleted_count or 1),
    )


# ==============================================================================
# Strict device_id /contacts Router (mounted at /contacts)
# ==============================================================================

@device_contacts_router.get(
    "",
    response_model=List[ContactResponse],
    summary="List emergency contacts strictly filtered by device_id",
)
@device_contacts_router.get(
    "/",
    response_model=List[ContactResponse],
    include_in_schema=False,
)
def list_device_contacts(
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter cannot be empty.",
        )

    return (
        db.query(EmergencyContact)
        .filter(EmergencyContact.device_id == clean_device_id)
        .order_by(EmergencyContact.is_primary.desc(), EmergencyContact.name.asc())
        .all()
    )


@device_contacts_router.post(
    "",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Add a device-isolated emergency contact",
)
@device_contacts_router.post(
    "/",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
def create_device_contact(
    contact_in: ContactCreate,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _create_contact_impl(
        contact_in=contact_in,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=True,
    )


@device_contacts_router.put(
    "/{contact_id}",
    response_model=ContactResponse,
    summary="Update a device-isolated emergency contact",
)
@device_contacts_router.patch(
    "/{contact_id}",
    response_model=ContactResponse,
    include_in_schema=False,
)
def update_device_contact(
    contact_id: int,
    contact_in: ContactUpdate,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _update_contact_impl(
        contact_id=contact_id,
        contact_in=contact_in,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=True,
    )


@device_contacts_router.delete(
    "/{contact_id}",
    response_model=ContactDeleteResponse,
    status_code=status.HTTP_200_OK,
    summary="Permanently delete a contact matching id and device_id",
)
def delete_device_contact(
    contact_id: int,
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _delete_contact_impl(
        contact_id=contact_id,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=True,
    )


# ==============================================================================
# /api/v1/contacts Routes
# ==============================================================================

@router.get(
    "/",
    response_model=List[ContactResponse],
    summary="List emergency contacts",
    description="Returns emergency contacts filtered strictly by device_id (or authenticated user).",
)
@router.get(
    "",
    response_model=List[ContactResponse],
    include_in_schema=False,
)
def list_contacts(
    device_id: Optional[str] = Query(None, description="Unique device UUID v4"),
    user_id: Optional[int] = None,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if clean_device_id:
        return (
            db.query(EmergencyContact)
            .filter(EmergencyContact.device_id == clean_device_id)
            .order_by(EmergencyContact.is_primary.desc(), EmergencyContact.name.asc())
            .all()
        )

    if current_user:
        return (
            db.query(EmergencyContact)
            .filter(EmergencyContact.user_id == current_user.id)
            .order_by(EmergencyContact.is_primary.desc(), EmergencyContact.name.asc())
            .all()
        )

    if user_id is not None:
        return (
            db.query(EmergencyContact)
            .filter(EmergencyContact.user_id == user_id, EmergencyContact.device_id.is_(None))
            .order_by(EmergencyContact.is_primary.desc(), EmergencyContact.name.asc())
            .all()
        )

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Authentication or device_id parameter is required.",
    )


@router.get(
    "/user/{user_id}",
    response_model=List[ContactResponse],
    summary="List contacts by user ID",
    description="Returns all emergency contacts for a specified user ID.",
)
@router.get(
    "/user/{user_id}/",
    response_model=List[ContactResponse],
    include_in_schema=False,
)
def list_contacts_by_user(user_id: int, db: Session = Depends(get_db)):
    return (
        db.query(EmergencyContact)
        .filter(EmergencyContact.user_id == user_id)
        .order_by(EmergencyContact.is_primary.desc(), EmergencyContact.name.asc())
        .all()
    )


@router.post(
    "/",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Add an emergency contact",
    description="Adds a trusted contact scoped strictly to the caller's device_id or authenticated account.",
)
@router.post(
    "",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
def add_contact(
    contact_in: ContactCreate,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _create_contact_impl(
        contact_in=contact_in,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=False,
    )


@router.patch(
    "/{contact_id}",
    response_model=ContactResponse,
    summary="Update an emergency contact",
    description="Updates an emergency contact details or primary responder status.",
)
@router.patch(
    "/{contact_id}/",
    response_model=ContactResponse,
    include_in_schema=False,
)
@router.put(
    "/{contact_id}",
    response_model=ContactResponse,
    include_in_schema=False,
)
@router.put(
    "/{contact_id}/",
    response_model=ContactResponse,
    include_in_schema=False,
)
def update_contact(
    contact_id: int,
    contact_in: ContactUpdate,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _update_contact_impl(
        contact_id=contact_id,
        contact_in=contact_in,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=False,
    )


@router.delete(
    "/{contact_id}",
    response_model=ContactDeleteResponse,
    status_code=status.HTTP_200_OK,
    summary="Remove an emergency contact",
    description="Permanently removes an emergency contact matching ID and device_id (or authenticated user).",
)
@router.delete(
    "/{contact_id}/",
    response_model=ContactDeleteResponse,
    status_code=status.HTTP_200_OK,
    include_in_schema=False,
)
def remove_contact(
    contact_id: int,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _delete_contact_impl(
        contact_id=contact_id,
        current_user=current_user,
        db=db,
        device_id_query=device_id,
        require_device_id=False,
    )
