from datetime import datetime, timezone
from sqlalchemy import Boolean, Column, DateTime, Float, Integer, String
from app.core.database import Base
from app.models.base import TimestampMixin


class LiveSession(Base, TimestampMixin):
    """
    Stores active and historical real-time SOS live location tracking sessions.
    """

    __tablename__ = "live_sessions"

    session_id = Column(String(64), primary_key=True, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    user_name = Column(String(120), nullable=False, default="Emergency User")
    lat = Column(Float, nullable=False)
    lon = Column(Float, nullable=False)
    accuracy = Column(Float, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
