from datetime import datetime, timezone
import logging
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_current_user_optional
from app.api.v1.endpoints.auth import get_or_create_device_user
from app.core.security import get_password_hash
from app.models.alert import SOSAlert, AlertStatus
from app.models.emergency_contact import EmergencyContact
from app.models.live_session import LiveSession
from app.models.location_log import LocationBreadcrumb
from app.models.user import User
from app.schemas.alert import (
    AlertCreate,
    AlertCancel,
    AlertResponse,
    AlertDetailResponse,
    AlertBreadcrumbDetail,
    DeleteAlertsResponse,
    NotificationDeliveryReport,
)
from app.schemas.live_session import WhatsAppDeliveryReport
from app.services.fcm_service import fcm_service
from app.services.whatsapp_service import whatsapp_service
from app.api.v1.endpoints.live_tracking import (
    _build_public_base_url,
    create_live_session_record,
    live_router,
)

logger = logging.getLogger("emergency_sos.sos")

router = APIRouter()
router.include_router(live_router)

alerts_router = APIRouter()


def _normalize_device_id(raw_device_id: Optional[str]) -> Optional[str]:
    if raw_device_id is None:
        return None
    cleaned = raw_device_id.strip()
    return cleaned if cleaned else None


def _ensure_user_record(db: Session, target_user_id: int) -> User:
    user = db.query(User).filter(User.id == target_user_id).first()
    if user:
        return user
    if target_user_id == 1:
        user = User(
            id=1,
            email="user1@emergencysos.org",
            phone_number="+15550000001",
            full_name="Emergency User",
            hashed_password=get_password_hash("default-user-password-123!"),
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        return user
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"User with ID {target_user_id} not found.",
    )


async def _create_sos_alert_impl(
    alert_in: AlertCreate,
    request: Request,
    current_user: Optional[User],
    db: Session,
    require_device_id: bool = False,
) -> AlertResponse:
    clean_device_id = _normalize_device_id(alert_in.device_id)
    if (require_device_id or current_user is None) and not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id is required to create and isolate emergency alerts.",
        )

    if clean_device_id:
        user = get_or_create_device_user(db=db, device_id=clean_device_id)
        target_user_id = current_user.id if current_user else user.id
    else:
        target_user_id = current_user.id if current_user else (alert_in.user_id or 1)
        user = _ensure_user_record(db, target_user_id)

    google_maps_url = alert_in.google_maps_url or (
        f"https://www.google.com/maps/search/?api=1&query={alert_in.latitude},{alert_in.longitude}"
    )

    is_pre_cancelled = alert_in.status == AlertStatus.CANCELLED
    now_utc = datetime.now(timezone.utc)

    alert = SOSAlert(
        user_id=target_user_id,
        device_id=clean_device_id,
        status=AlertStatus.CANCELLED if is_pre_cancelled else AlertStatus.TRIGGERED,
        latitude=alert_in.latitude,
        longitude=alert_in.longitude,
        accuracy=alert_in.accuracy,
        address=alert_in.address,
        location_status=alert_in.location_status or "ACCURATE",
        google_maps_url=google_maps_url,
        message=alert_in.message or "Emergency SOS broadcast activated!",
        cancellation_reason=(
            alert_in.cancellation_reason or "Countdown cancelled by user"
            if is_pre_cancelled
            else None
        ),
        notification_status="CANCELLED" if is_pre_cancelled else "PENDING",
        contacts_alerted_count=alert_in.contacts_notified or 0,
        triggered_at=now_utc,
        resolved_at=now_utc if is_pre_cancelled else None,
    )
    db.add(alert)
    db.commit()
    db.refresh(alert)

    if is_pre_cancelled:
        return AlertResponse.model_validate(alert)

    contacts_query = db.query(EmergencyContact)
    if clean_device_id:
        contacts = contacts_query.filter(EmergencyContact.device_id == clean_device_id).all()
    else:
        contacts = contacts_query.filter(EmergencyContact.user_id == target_user_id).all()
    push_tokens = [user.fcm_token] if user.fcm_token else []

    delivery_data = await fcm_service.send_sos_alert(
        tokens=push_tokens,
        alert_id=alert.id,
        user_name=user.full_name,
        latitude=alert.latitude,
        longitude=alert.longitude,
        google_maps_url=google_maps_url,
    )

    alert.notification_status = delivery_data["delivery_status"]
    alert.contacts_alerted_count = max(
        int(delivery_data["confirmed_count"] or 0),
        int(alert_in.contacts_notified or 0),
    )
    db.commit()
    db.refresh(alert)

    tracking_url: Optional[str] = None
    whatsapp_report_dict: Optional[dict] = None
    try:
        existing_live_session = (
            db.query(LiveSession)
            .filter(LiveSession.session_id == alert_in.live_session_id)
            .first()
            if alert_in.live_session_id
            else None
        )
        if existing_live_session:
            tracking_url = f"{_build_public_base_url(request)}/track/{existing_live_session.session_id}"
        else:
            live_session = create_live_session_record(
                db,
                user_id=target_user_id,
                user_name=user.full_name or "Emergency User",
                lat=alert.latitude,
                lon=alert.longitude,
                accuracy=alert.accuracy,
            )
            tracking_url = f"{_build_public_base_url(request)}/track/{live_session.session_id}"
            whatsapp_report_dict = await whatsapp_service.send_emergency_whatsapp_alerts(
                contacts=contacts,
                user_name=user.full_name or "Emergency User",
                latitude=alert.latitude,
                longitude=alert.longitude,
                tracking_url=tracking_url,
            )
    except Exception as wa_err:
        logger.warning("WhatsApp dispatch / live session helper failed gracefully on SOS trigger: %s", wa_err)

    alert_response = AlertResponse.model_validate(alert)
    alert_response.delivery_report = NotificationDeliveryReport(**delivery_data)
    alert_response.tracking_url = tracking_url
    if whatsapp_report_dict:
        alert_response.whatsapp_delivery = WhatsAppDeliveryReport(**whatsapp_report_dict)
    return alert_response


def _delete_alerts_for_device_impl(
    db: Session,
    device_id: str,
    before: Optional[datetime] = None,
) -> DeleteAlertsResponse:
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter is required.",
        )

    query = db.query(SOSAlert.id).filter(SOSAlert.device_id == clean_device_id)
    if before is not None:
        cutoff = before.replace(tzinfo=None) if before.tzinfo else before
        query = query.filter(SOSAlert.triggered_at <= cutoff)

    matching_ids = [row[0] for row in query.all()]
    if not matching_ids:
        return DeleteAlertsResponse(status="deleted", deleted_count=0)

    db.query(LocationBreadcrumb).filter(
        LocationBreadcrumb.alert_id.in_(matching_ids)
    ).delete(synchronize_session=False)

    deleted_count = (
        db.query(SOSAlert)
        .filter(
            SOSAlert.device_id == clean_device_id,
            SOSAlert.id.in_(matching_ids),
        )
        .delete(synchronize_session=False)
    )
    db.commit()
    return DeleteAlertsResponse(status="deleted", deleted_count=int(deleted_count or 0))


def _delete_single_alert_impl(
    db: Session,
    alert_id: int,
    device_id: str,
) -> DeleteAlertsResponse:
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter is required.",
        )

    alert = (
        db.query(SOSAlert)
        .filter(SOSAlert.id == alert_id, SOSAlert.device_id == clean_device_id)
        .first()
    )
    if not alert:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SOS alert with ID {alert_id} not found for this device.",
        )

    db.query(LocationBreadcrumb).filter(
        LocationBreadcrumb.alert_id == alert_id
    ).delete(synchronize_session=False)

    deleted_count = (
        db.query(SOSAlert)
        .filter(SOSAlert.id == alert_id, SOSAlert.device_id == clean_device_id)
        .delete(synchronize_session=False)
    )
    db.commit()
    return DeleteAlertsResponse(status="deleted", deleted_count=int(deleted_count or 0))


def _cancel_alert_impl(
    db: Session,
    alert_id: int,
    cancel_in: Optional[AlertCancel],
    current_user: Optional[User],
    device_id: Optional[str] = None,
    target_status: AlertStatus = AlertStatus.CANCELLED,
) -> SOSAlert:
    clean_device_id = _normalize_device_id(device_id)
    query = db.query(SOSAlert).filter(SOSAlert.id == alert_id)
    if clean_device_id:
        query = query.filter(SOSAlert.device_id == clean_device_id)
    elif current_user:
        query = query.filter(SOSAlert.user_id == current_user.id)

    alert = query.first()
    if not alert:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SOS alert with ID {alert_id} not found.",
        )

    default_reason = "Resolved" if target_status == AlertStatus.RESOLVED else "Cancelled by user"
    reason = cancel_in.reason if cancel_in and cancel_in.reason else default_reason
    alert.status = target_status
    alert.cancellation_reason = reason
    alert.resolved_at = datetime.now(timezone.utc)

    db.commit()
    db.refresh(alert)
    return alert


# ==============================================================================
# Device-Isolated /alerts Router (mounted at /alerts and /api/v1/alerts)
# ==============================================================================

@alerts_router.post(
    "",
    response_model=AlertResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a device-isolated alert",
)
@alerts_router.post(
    "/",
    response_model=AlertResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
async def create_isolated_alert(
    alert_in: AlertCreate,
    request: Request,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return await _create_sos_alert_impl(
        alert_in=alert_in,
        request=request,
        current_user=current_user,
        db=db,
        require_device_id=True,
    )


@alerts_router.get(
    "",
    response_model=List[AlertResponse],
    summary="Fetch alerts strictly filtered by device_id",
)
@alerts_router.get(
    "/",
    response_model=List[AlertResponse],
    include_in_schema=False,
)
def list_device_alerts(
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    status_filter: Optional[AlertStatus] = Query(None, description="Optional status filter"),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if not clean_device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="device_id query parameter cannot be empty.",
        )

    query = db.query(SOSAlert).filter(SOSAlert.device_id == clean_device_id)
    if status_filter:
        query = query.filter(SOSAlert.status == status_filter)

    return query.order_by(SOSAlert.triggered_at.desc()).all()


@alerts_router.delete(
    "",
    response_model=DeleteAlertsResponse,
    summary="Delete all alerts for a specific device_id",
)
@alerts_router.delete(
    "/",
    response_model=DeleteAlertsResponse,
    include_in_schema=False,
)
def delete_all_device_alerts(
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    before: Optional[datetime] = Query(None, description="Optional upper timestamp bound"),
    db: Session = Depends(get_db),
):
    return _delete_alerts_for_device_impl(db=db, device_id=device_id, before=before)


@alerts_router.delete(
    "/{alert_id}",
    response_model=DeleteAlertsResponse,
    summary="Delete a single alert owned by device_id",
)
def delete_single_device_alert(
    alert_id: int,
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    db: Session = Depends(get_db),
):
    return _delete_single_alert_impl(db=db, alert_id=alert_id, device_id=device_id)


@alerts_router.patch(
    "/{alert_id}/cancel",
    response_model=AlertResponse,
    summary="Cancel an alert",
)
def cancel_device_alert(
    alert_id: int,
    cancel_in: Optional[AlertCancel] = None,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _cancel_alert_impl(
        db=db,
        alert_id=alert_id,
        cancel_in=cancel_in,
        current_user=current_user,
        device_id=device_id,
        target_status=AlertStatus.CANCELLED,
    )


@alerts_router.patch(
    "/{alert_id}/resolve",
    response_model=AlertResponse,
    summary="Resolve an alert",
)
def resolve_device_alert(
    alert_id: int,
    cancel_in: Optional[AlertCancel] = None,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _cancel_alert_impl(
        db=db,
        alert_id=alert_id,
        cancel_in=cancel_in,
        current_user=current_user,
        device_id=device_id,
        target_status=AlertStatus.RESOLVED,
    )


# ==============================================================================
# Core /api/v1/sos Routes
# ==============================================================================

@router.post(
    "/trigger",
    response_model=AlertResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create SOS emergency alert",
    description="Registers an active emergency SOS alert with initial GPS coordinates and notifies contacts.",
)
async def create_sos_alert(
    alert_in: AlertCreate,
    request: Request,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return await _create_sos_alert_impl(
        alert_in=alert_in,
        request=request,
        current_user=current_user,
        db=db,
        require_device_id=False,
    )


@router.get(
    "/active",
    response_model=Optional[AlertResponse],
    summary="Fetch current active SOS alert",
    description="Returns the currently active emergency alert for this device or authenticated user.",
)
def get_active_sos(
    device_id: Optional[str] = Query(None, description="Unique device UUID v4"),
    user_id: Optional[int] = None,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if clean_device_id:
        return (
            db.query(SOSAlert)
            .filter(
                SOSAlert.device_id == clean_device_id,
                SOSAlert.status.in_([AlertStatus.TRIGGERED, AlertStatus.ACKNOWLEDGED]),
            )
            .order_by(SOSAlert.triggered_at.desc())
            .first()
        )

    target_user_id = current_user.id if current_user else user_id
    if not target_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authentication required or specify device_id/user_id parameter.",
        )

    return (
        db.query(SOSAlert)
        .filter(
            SOSAlert.user_id == target_user_id,
            SOSAlert.status.in_([AlertStatus.TRIGGERED, AlertStatus.ACKNOWLEDGED]),
        )
        .order_by(SOSAlert.triggered_at.desc())
        .first()
    )


@router.get(
    "/history",
    response_model=List[AlertResponse],
    summary="Fetch emergency history",
    description="Retrieves archived emergency incidents strictly isolated by device_id (or authenticated Bearer user).",
)
@router.get(
    "",
    response_model=List[AlertResponse],
    include_in_schema=False,
)
@router.get(
    "/",
    response_model=List[AlertResponse],
    include_in_schema=False,
)
def fetch_emergency_history(
    device_id: Optional[str] = Query(None, description="Unique device UUID v4"),
    user_id: Optional[int] = None,
    status_filter: Optional[AlertStatus] = Query(None, description="Filter by status (RESOLVED, CANCELLED, TRIGGERED)"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    clean_device_id = _normalize_device_id(device_id)
    if clean_device_id:
        query = db.query(SOSAlert).filter(SOSAlert.device_id == clean_device_id)
    elif current_user:
        query = db.query(SOSAlert).filter(SOSAlert.user_id == current_user.id)
    else:
        # Never expose shared or legacy rows when neither device_id nor auth token is present
        return []

    if status_filter:
        query = query.filter(SOSAlert.status == status_filter)

    return query.order_by(SOSAlert.triggered_at.desc()).all()


@router.delete(
    "/history",
    response_model=DeleteAlertsResponse,
    summary="Delete all alerts for a specific device_id",
)
@router.delete(
    "/alerts",
    response_model=DeleteAlertsResponse,
    include_in_schema=False,
)
def delete_sos_history(
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    before: Optional[datetime] = Query(None, description="Optional upper timestamp bound"),
    db: Session = Depends(get_db),
):
    return _delete_alerts_for_device_impl(db=db, device_id=device_id, before=before)


@router.patch(
    "/{alert_id}/cancel",
    response_model=AlertResponse,
    summary="Cancel emergency alert",
    description="Resolves or cancels an active emergency alert, recording the reason and resolution time.",
)
def cancel_emergency_alert(
    alert_id: int,
    cancel_in: Optional[AlertCancel] = None,
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _cancel_alert_impl(
        db=db,
        alert_id=alert_id,
        cancel_in=cancel_in,
        current_user=current_user,
        device_id=device_id,
        target_status=AlertStatus.CANCELLED,
    )


@router.delete(
    "/{alert_id}",
    response_model=DeleteAlertsResponse,
    summary="Delete a single SOS alert for a device_id",
)
def delete_single_sos_alert(
    alert_id: int,
    device_id: str = Query(..., min_length=1, description="Unique device UUID v4"),
    db: Session = Depends(get_db),
):
    return _delete_single_alert_impl(db=db, alert_id=alert_id, device_id=device_id)


@router.get(
    "/{alert_id}",
    response_model=AlertDetailResponse,
    summary="Fetch alert details with GPS breadcrumbs",
    description="Returns an emergency alert along with its streamed GPS breadcrumb trail.",
)
def get_alert_detail(
    alert_id: int,
    db: Session = Depends(get_db),
):
    alert = db.query(SOSAlert).filter(SOSAlert.id == alert_id).first()
    if not alert:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SOS alert with ID {alert_id} not found.",
        )

    contacts_count = (
        db.query(EmergencyContact)
        .filter(EmergencyContact.user_id == alert.user_id)
        .count()
    )

    breadcrumbs_data = [
        AlertBreadcrumbDetail.model_validate(b) for b in alert.breadcrumbs
    ]

    response = AlertDetailResponse(
        id=alert.id,
        user_id=alert.user_id,
        device_id=alert.device_id,
        status=alert.status,
        latitude=alert.latitude,
        longitude=alert.longitude,
        accuracy=alert.accuracy,
        address=alert.address,
        message=alert.message,
        cancellation_reason=alert.cancellation_reason,
        triggered_at=alert.triggered_at,
        resolved_at=alert.resolved_at,
        created_at=alert.created_at,
        updated_at=alert.updated_at,
        breadcrumbs=breadcrumbs_data,
        contacts_notified_count=contacts_count,
    )
    return response
