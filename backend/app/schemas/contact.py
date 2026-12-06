from datetime import datetime
from typing import Optional
from pydantic import BaseModel, ConfigDict, EmailStr, Field


class ContactBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=120, description="Contact full name")
    phone_number: str = Field(..., min_length=3, max_length=25, description="Contact phone number")
    relationship_label: Optional[str] = Field("Family", max_length=50, description="e.g. Spouse, Parent, Doctor")
    relationship: Optional[str] = Field(None, max_length=50, description="Alias for relationship_label")
    priority: Optional[str] = Field(None, description="Optional priority level string")
    priority_level: Optional[str] = Field(None, description="Alias for priority")
    email: Optional[str] = Field(None, description="Optional email for notification relay")
    is_primary: Optional[bool] = Field(False, description="Set as primary first-responder contact")


class ContactCreate(ContactBase):
    user_id: Optional[int] = Field(None, description="Optional explicit user_id if not extracted from auth token")
    device_id: Optional[str] = Field(None, max_length=128, description="Unique device UUID v4")


class ContactUpdate(BaseModel):
    device_id: Optional[str] = Field(None, max_length=128)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    phone_number: Optional[str] = Field(None, min_length=3, max_length=25)
    relationship_label: Optional[str] = Field(None, max_length=50)
    relationship: Optional[str] = Field(None, max_length=50)
    priority: Optional[str] = None
    priority_level: Optional[str] = None
    email: Optional[str] = None
    is_primary: Optional[bool] = None


class ContactResponse(ContactBase):
    id: int
    user_id: int
    device_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class ContactDeleteResponse(BaseModel):
    status: str = "deleted"
    message: str
    id: int
    deleted_count: int = 1
