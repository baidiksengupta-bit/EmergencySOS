from datetime import datetime, timezone
from typing import Optional, List
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.models.alert import AlertStatus
from app.schemas.live_session import WhatsAppDeliveryReport


class NotificationDeliveryReport(BaseModel):
    provider: str = "firebase_fcm"
    delivery_status: str = Field(
        ...,
        description="ACCEPTED (provider confirmed acceptance), FAILED, UNCONFIGURED, NO_RECIPIENTS, or OFFLINE",
    )
    confirmed_count: int = 0
    failed_count: int = 0
    recipient_count: int = 0
    details: str
    google_maps_url: Optional[str] = None


class AlertBase(BaseModel):
    latitude: float = Field(..., ge=-90.0, le=90.0, description="GPS Latitude (-90 to +90)")
    longitude: float = Field(..., ge=-180.0, le=180.0, description="GPS Longitude (-180 to +180)")
    accuracy: Optional[float] = Field(None, description="GPS Accuracy in meters")
    address: Optional[str] = Field(None, max_length=255, description="Reverse-geocoded street address")
    message: Optional[str] = Field("Emergency SOS broadcast activated!", max_length=500)
    location_status: Optional[str] = Field("ACCURATE", description="ACCURATE, DEGRADED, or UNAVAILABLE")
    google_maps_url: Optional[str] = Field(None, max_length=500, description="Google Maps location link")


class AlertCreate(AlertBase):
    user_id: Optional[int] = Field(None, description="User ID triggering the alert (auto-filled if authenticated)")
    device_id: Optional[str] = Field(
        None,
        max_length=128,
        description="Unique device identifier (UUID v4) for isolating alerts per device",
    )
    live_session_id: Optional[str] = Field(
        None,
        max_length=64,
        description="Optional pre-started live tracking session_id (skips creating a duplicate session/WhatsApp dispatch)",
    )
    status: Optional[AlertStatus] = Field(
        None,
        description="Optional initial status (e.g. CANCELLED when logging a cancelled countdown)",
    )
    cancellation_reason: Optional[str] = Field(
        None,
        max_length=255,
        description="Optional cancellation reason when logging a cancelled alert",
    )
    contacts_notified: Optional[int] = Field(
        None,
        ge=0,
        description="Optional client-side SMS contacts count when SMS dispatch runs on-device",
    )


class AlertCancel(BaseModel):
    reason: Optional[str] = Field("False Alarm / Resolved", max_length=255, description="Cancellation notes")
    pin: Optional[str] = Field(None, max_length=10, description="Optional safety PIN confirmation")


class AlertResponse(AlertBase):
    id: int
    user_id: int
    device_id: Optional[str] = None
    status: AlertStatus
    notification_status: str = "PENDING"
    contacts_alerted_count: int = 0
    cancellation_reason: Optional[str] = None
    triggered_at: datetime
    resolved_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    delivery_report: Optional[NotificationDeliveryReport] = None
    tracking_url: Optional[str] = None
    whatsapp_delivery: Optional[WhatsAppDeliveryReport] = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("triggered_at", "resolved_at", "created_at", "updated_at")
    @classmethod
    def ensure_utc(cls, v: Optional[datetime]) -> Optional[datetime]:
        if v is None:
            return None
        if v.tzinfo is None:
            return v.replace(tzinfo=timezone.utc)
        return v.astimezone(timezone.utc)


class AlertBreadcrumbDetail(BaseModel):
    id: int
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    speed: Optional[float] = None
    heading: Optional[float] = None
    recorded_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @field_validator("recorded_at")
    @classmethod
    def ensure_recorded_utc(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            return v.replace(tzinfo=timezone.utc)
        return v.astimezone(timezone.utc)


class AlertDetailResponse(AlertResponse):
    breadcrumbs: List[AlertBreadcrumbDetail] = []
    contacts_notified_count: int = 0


class DeleteAlertsResponse(BaseModel):
    status: str = "deleted"
    deleted_count: int = 0
