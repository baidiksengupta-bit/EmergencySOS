from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.core.database import Base, engine, run_startup_migrations
import app.models  # Ensure all SQLAlchemy models are registered
from app.api.v1.api import api_router
from app.api.v1.endpoints.auth import profile_router
from app.api.v1.endpoints.contacts import device_contacts_router
from app.api.v1.endpoints.live_tracking import live_router, track_router
from app.api.v1.endpoints.sos import alerts_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Application lifespan context:
    Initializes database tables and runs idempotent migrations on startup.
    """
    Base.metadata.create_all(bind=engine)
    run_startup_migrations(engine)
    yield


app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.VERSION,
    description="EmergencySOS RESTful API Backend for mobile location tracking, alert broadcasts, and contacts management.",
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Configure CORS Middleware for Mobile Expo client communication
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register API routers
app.include_router(api_router, prefix=settings.API_V1_STR)
app.include_router(profile_router, prefix="/profile", tags=["Device Profile"], include_in_schema=False)
app.include_router(device_contacts_router, prefix="/contacts", tags=["Emergency Contacts"], include_in_schema=False)
app.include_router(alerts_router, prefix="/alerts", tags=["Emergency Alerts"], include_in_schema=False)
app.include_router(live_router, prefix="/sos", tags=["Live Tracking"], include_in_schema=False)
app.include_router(track_router, tags=["Live Tracking"])


@app.get("/health", tags=["Health"], include_in_schema=False)
def root_health():
    return {
        "status": "online",
        "app_name": settings.PROJECT_NAME,
        "version": settings.VERSION,
        "environment": settings.ENVIRONMENT,
    }


@app.get("/", tags=["Root"])
def root():
    return {
        "service": settings.PROJECT_NAME,
        "version": settings.VERSION,
        "docs_url": "/docs",
        "health_check": f"{settings.API_V1_STR}/health",
    }
