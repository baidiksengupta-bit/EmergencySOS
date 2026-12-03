from datetime import datetime, timezone
from typing import Any, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _normalize_coord_aliases(data: Any) -> Any:
    """Allow latitude/longitude aliases alongside lat/lon without breaking validation."""
    if isinstance(data, dict):
        normalized = dict(data)
        if "lat" not in normalized and "latitude" in normalized:
            normalized["lat"] = normalized["latitude"]
        if "lon" not in normalized and "longitude" in normalized:
            normalized["lon"] = normalized["longitude"]
        return normalized
    return data


def _ensure_utc_datetime(value: datetime) -> datetime:
    """Attach UTC tzinfo when SQLite returns naive datetimes so JS clients parse UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


class LiveSessionStartRequest(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0, description="Initial GPS latitude (-90 to +90)")
    lon: float = Field(..., ge=-180.0, le=180.0, description="Initial GPS longitude (-180 to +180)")
    accuracy: Optional[float] = Field(None, ge=0.0, description="GPS accuracy in meters")
    user_id: Optional[int] = Field(None, description="Optional user ID (resolved from token if authenticated)")
    user_name: Optional[str] = Field(None, max_length=120, description="Display name shown on the live map")

    @model_validator(mode="before")
    @classmethod
    def normalize_aliases(cls, data: Any) -> Any:
        return _normalize_coord_aliases(data)


class LiveSessionUpdateRequest(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0, description="Updated GPS latitude (-90 to +90)")
    lon: float = Field(..., ge=-180.0, le=180.0, description="Updated GPS longitude (-180 to +180)")
    accuracy: Optional[float] = Field(None, ge=0.0, description="GPS accuracy in meters")

    @model_validator(mode="before")
    @classmethod
    def normalize_aliases(cls, data: Any) -> Any:
        return _normalize_coord_aliases(data)


class LiveSessionStatusResponse(BaseModel):
    session_id: str
    user_id: Optional[int] = None
    user_name: str
    lat: float
    lon: float
    accuracy: Optional[float] = None
    is_active: bool
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @field_validator("updated_at")
    @classmethod
    def normalize_updated_at(cls, v: datetime) -> datetime:
        return _ensure_utc_datetime(v)


class WhatsAppDeliveryReport(BaseModel):
    provider: str = "unconfigured"
    delivery_status: str = Field(
        ...,
        description="ACCEPTED, PARTIAL, FAILED, UNCONFIGURED, or NO_RECIPIENTS",
    )
    confirmed_count: int = 0
    failed_count: int = 0
    recipient_count: int = 0
    details: str


class LiveSessionStartResponse(LiveSessionStatusResponse):
    tracking_url: str
    whatsapp_delivery: Optional[WhatsAppDeliveryReport] = None
