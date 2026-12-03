from datetime import datetime, timezone
import html
import json
import logging
import uuid
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user_optional, get_db
from app.models.emergency_contact import EmergencyContact
from app.models.live_session import LiveSession
from app.models.user import User
from app.schemas.live_session import (
    LiveSessionStartRequest,
    LiveSessionStartResponse,
    LiveSessionStatusResponse,
    LiveSessionUpdateRequest,
    WhatsAppDeliveryReport,
)
from app.services.whatsapp_service import whatsapp_service

logger = logging.getLogger("emergency_sos.live_tracking")

live_router = APIRouter()
track_router = APIRouter()


def _build_public_base_url(request: Request) -> str:
    """Resolve the public base URL honoring reverse-proxy headers (e.g. Render TLS)."""
    forwarded_proto = request.headers.get("x-forwarded-proto")
    forwarded_host = request.headers.get("x-forwarded-host")
    if forwarded_host:
        proto = (forwarded_proto or request.url.scheme or "https").split(",")[0].strip()
        host = forwarded_host.split(",")[0].strip()
        return f"{proto}://{host}"
    if forwarded_proto:
        proto = forwarded_proto.split(",")[0].strip()
        return f"{proto}://{request.url.netloc}"
    return str(request.base_url).rstrip("/")


def _format_tracking_html(session: LiveSession) -> str:
    """Render a standalone mobile-friendly Leaflet + OpenStreetMap live tracking page."""
    updated_at = session.updated_at
    if updated_at.tzinfo is None:
        updated_at = updated_at.replace(tzinfo=timezone.utc)
    else:
        updated_at = updated_at.astimezone(timezone.utc)

    safe_name = html.escape(session.user_name or "Emergency User")
    safe_session_id = html.escape(session.session_id)
    initial_payload = json.dumps(
        {
            "session_id": session.session_id,
            "user_name": session.user_name or "Emergency User",
            "lat": session.lat,
            "lon": session.lon,
            "accuracy": session.accuracy,
            "is_active": bool(session.is_active),
            "updated_at": updated_at.isoformat(),
        }
    ).replace("</", "<\\/")

    directions_url = (
        f"https://www.google.com/maps/dir/?api=1&destination={session.lat},{session.lon}"
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>Live SOS Tracking &bull; {safe_name}</title>
  <link
    rel="stylesheet"
    href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"
    integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="
    crossorigin=""
  />
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html, body {{
      height: 100%;
      width: 100%;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #0b0f19;
      color: #f8fafc;
      overflow: hidden;
    }}
    .app-shell {{
      display: flex;
      flex-direction: column;
      height: 100dvh;
      width: 100%;
    }}
    .top-bar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: rgba(15, 23, 42, 0.96);
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      z-index: 1000;
    }}
    .identity {{
      min-width: 0;
    }}
    .identity h1 {{
      font-size: 16px;
      font-weight: 700;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .identity p {{
      font-size: 12px;
      color: #94a3b8;
      margin-top: 2px;
    }}
    .status-pill {{
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.4px;
      flex-shrink: 0;
      background: rgba(239, 68, 68, 0.18);
      color: #fca5a5;
      border: 1px solid rgba(239, 68, 68, 0.45);
    }}
    .status-pill.ended {{
      background: rgba(100, 116, 139, 0.22);
      color: #cbd5e1;
      border-color: rgba(148, 163, 184, 0.35);
    }}
    .pulse-dot {{
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #ef4444;
      box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7);
      animation: pulse 1.6s infinite;
    }}
    .status-pill.ended .pulse-dot {{
      background: #94a3b8;
      animation: none;
      box-shadow: none;
    }}
    @keyframes pulse {{
      0% {{ box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.75); }}
      70% {{ box-shadow: 0 0 0 9px rgba(239, 68, 68, 0); }}
      100% {{ box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }}
    }}
    #map {{
      flex: 1;
      width: 100%;
      min-height: 280px;
      background: #1e293b;
    }}
    .sos-marker-wrapper {{
      background: transparent;
      border: none;
    }}
    .sos-marker-pin {{
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #ef4444;
      border: 3px solid #ffffff;
      box-shadow: 0 0 0 6px rgba(239, 68, 68, 0.28), 0 4px 12px rgba(0, 0, 0, 0.45);
    }}
    .info-card {{
      background: #0f172a;
      border-top: 1px solid rgba(148, 163, 184, 0.2);
      padding: 14px 16px calc(16px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 12px;
      z-index: 1000;
    }}
    .meta-grid {{
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }}
    .meta-box {{
      background: rgba(30, 41, 59, 0.75);
      border: 1px solid rgba(148, 163, 184, 0.14);
      border-radius: 12px;
      padding: 10px 12px;
    }}
    .meta-label {{
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #94a3b8;
      margin-bottom: 3px;
    }}
    .meta-value {{
      font-size: 13px;
      font-weight: 600;
      color: #f8fafc;
      word-break: break-word;
    }}
    .actions {{
      display: flex;
      gap: 10px;
    }}
    .btn {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      text-decoration: none;
      border: none;
      border-radius: 12px;
      font-size: 15px;
      font-weight: 700;
      padding: 13px 16px;
      cursor: pointer;
      transition: opacity 0.15s ease, transform 0.1s ease;
    }}
    .btn:active {{
      transform: scale(0.99);
    }}
    .btn-primary {{
      flex: 1;
      background: #dc2626;
      color: #ffffff;
    }}
    .btn-secondary {{
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid rgba(148, 163, 184, 0.28);
      padding: 13px 14px;
    }}
    .poll-note {{
      text-align: center;
      font-size: 12px;
      color: #94a3b8;
    }}
    @media (max-width: 480px) {{
      .meta-grid {{
        grid-template-columns: 1fr;
      }}
    }}
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="top-bar">
      <div class="identity">
        <h1 id="user-heading">{safe_name}</h1>
        <p id="session-subtitle">Session #{safe_session_id[:8]}</p>
      </div>
      <div id="status-pill" class="status-pill {'ended' if not session.is_active else ''}">
        <span class="pulse-dot"></span>
        <span id="status-text">{'LIVE' if session.is_active else 'ENDED'}</span>
      </div>
    </header>

    <div id="map" role="region" aria-label="Live Emergency Map"></div>

    <section class="info-card">
      <div class="meta-grid">
        <div class="meta-box">
          <div class="meta-label">Last Updated</div>
          <div class="meta-value" id="last-updated">Loading...</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Coordinates &amp; Accuracy</div>
          <div class="meta-value" id="coords-display">{session.lat:.5f}, {session.lon:.5f}</div>
        </div>
      </div>

      <div class="actions">
        <a
          id="directions-btn"
          class="btn btn-primary"
          href="{directions_url}"
          target="_blank"
          rel="noopener noreferrer"
        >
          Get Directions
        </a>
        <button id="recenter-btn" class="btn btn-secondary" type="button">
          Center
        </button>
      </div>

      <div class="poll-note" id="poll-note">
        {'Auto-updating every 5 seconds' if session.is_active else 'SOS tracking session has ended.'}
      </div>
    </section>
  </div>

  <script
    src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
    integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="
    crossorigin=""
  ></script>
  <script>
    (function () {{
      var state = {initial_payload};
      var autoFollow = true;
      var pollTimer = null;

      var statusPill = document.getElementById("status-pill");
      var statusText = document.getElementById("status-text");
      var lastUpdatedEl = document.getElementById("last-updated");
      var coordsEl = document.getElementById("coords-display");
      var directionsBtn = document.getElementById("directions-btn");
      var recenterBtn = document.getElementById("recenter-btn");
      var pollNote = document.getElementById("poll-note");

      var map = L.map("map", {{
        zoomControl: true
      }}).setView([state.lat, state.lon], 16);

      L.tileLayer("https://{{s}}.tile.openstreetmap.org/{{z}}/{{x}}/{{y}}.png", {{
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors"
      }}).addTo(map);

      var liveIcon = L.divIcon({{
        className: "sos-marker-wrapper",
        html: '<div class="sos-marker-pin"></div>',
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      }});

      var marker = L.marker([state.lat, state.lon], {{ icon: liveIcon }}).addTo(map);
      var accuracyCircle = null;

      if (typeof state.accuracy === "number" && state.accuracy > 0) {{
        accuracyCircle = L.circle([state.lat, state.lon], {{
          radius: state.accuracy,
          color: "#ef4444",
          fillColor: "#ef4444",
          fillOpacity: 0.14,
          weight: 1
        }}).addTo(map);
      }}

      map.on("dragstart", function () {{
        autoFollow = false;
      }});

      recenterBtn.addEventListener("click", function () {{
        autoFollow = true;
        map.setView([state.lat, state.lon], Math.max(map.getZoom(), 16), {{ animate: true }});
      }});

      function formatUpdatedTime(isoString) {{
        var dt = new Date(isoString);
        if (isNaN(dt.getTime())) return "Unknown";
        var diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
        var rel = diffSec < 5 ? "just now"
          : diffSec < 60 ? diffSec + "s ago"
          : Math.floor(diffSec / 60) + "m ago";
        return dt.toLocaleTimeString([], {{ hour: "2-digit", minute: "2-digit", second: "2-digit" }}) + " (" + rel + ")";
      }}

      function renderState(nextState) {{
        state = nextState;
        marker.setLatLng([state.lat, state.lon]);

        if (typeof state.accuracy === "number" && state.accuracy > 0) {{
          if (!accuracyCircle) {{
            accuracyCircle = L.circle([state.lat, state.lon], {{
              radius: state.accuracy,
              color: "#ef4444",
              fillColor: "#ef4444",
              fillOpacity: 0.14,
              weight: 1
            }}).addTo(map);
          }} else {{
            accuracyCircle.setLatLng([state.lat, state.lon]);
            accuracyCircle.setRadius(state.accuracy);
          }}
        }}

        if (autoFollow) {{
          map.panTo([state.lat, state.lon], {{ animate: true }});
        }}

        var accLabel = typeof state.accuracy === "number" ? " (\\u00B1" + Math.round(state.accuracy) + "m)" : "";
        coordsEl.textContent = Number(state.lat).toFixed(5) + ", " + Number(state.lon).toFixed(5) + accLabel;
        lastUpdatedEl.textContent = formatUpdatedTime(state.updated_at);
        directionsBtn.href = "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(state.lat + "," + state.lon);

        if (state.is_active) {{
          statusPill.classList.remove("ended");
          statusText.textContent = "LIVE";
          pollNote.textContent = "Auto-updating every 5 seconds";
        }} else {{
          statusPill.classList.add("ended");
          statusText.textContent = "ENDED";
          pollNote.textContent = "SOS tracking session has ended.";
          if (pollTimer) {{
            clearInterval(pollTimer);
            pollTimer = null;
          }}
        }}
      }}

      async function pollStatus() {{
        try {{
          var res = await fetch("/sos/live/" + encodeURIComponent(state.session_id) + "/status", {{
            cache: "no-store"
          }});
          if (!res.ok) return;
          var data = await res.json();
          renderState(data);
        }} catch (_err) {{
          // Ignore transient network errors and retry on next 5s tick
        }}
      }}

      renderState(state);

      setInterval(function () {{
        lastUpdatedEl.textContent = formatUpdatedTime(state.updated_at);
      }}, 1000);

      if (state.is_active) {{
        pollTimer = setInterval(pollStatus, 5000);
      }}
    }})();
  </script>
</body>
</html>
"""


def create_live_session_record(
    db: Session,
    *,
    user_id: Optional[int],
    user_name: str,
    lat: float,
    lon: float,
    accuracy: Optional[float] = None,
) -> LiveSession:
    """Create and persist a new active LiveSession record."""
    session = LiveSession(
        session_id=uuid.uuid4().hex,
        user_id=user_id,
        user_name=user_name,
        lat=lat,
        lon=lon,
        accuracy=accuracy,
        is_active=True,
        updated_at=datetime.now(timezone.utc),
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


@live_router.post(
    "/live/start",
    response_model=LiveSessionStartResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Start real-time SOS live location tracking session",
    description="Creates an active live tracking session and returns its session_id and public /track/{session_id} URL.",
)
async def start_live_session(
    payload: LiveSessionStartRequest,
    request: Request,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    resolved_user_id = current_user.id if current_user else payload.user_id

    resolved_name = (payload.user_name or "").strip()
    if not resolved_name and current_user:
        resolved_name = (current_user.full_name or "").strip()
    if not resolved_name and resolved_user_id:
        existing_user = db.query(User).filter(User.id == resolved_user_id).first()
        if existing_user and existing_user.full_name:
            resolved_name = existing_user.full_name.strip()
    if not resolved_name:
        resolved_name = "Emergency User"

    session = create_live_session_record(
        db,
        user_id=resolved_user_id,
        user_name=resolved_name,
        lat=payload.lat,
        lon=payload.lon,
        accuracy=payload.accuracy,
    )

    tracking_url = f"{_build_public_base_url(request)}/track/{session.session_id}"

    whatsapp_report_dict = None
    try:
        contacts = (
            db.query(EmergencyContact)
            .filter(EmergencyContact.user_id == resolved_user_id)
            .all()
            if resolved_user_id
            else []
        )
        whatsapp_report_dict = await whatsapp_service.send_emergency_whatsapp_alerts(
            contacts=contacts,
            user_name=resolved_name,
            latitude=session.lat,
            longitude=session.lon,
            tracking_url=tracking_url,
        )
    except Exception as err:
        logger.warning("WhatsApp dispatch failed gracefully during live start: %s", err)
        whatsapp_report_dict = {
            "provider": "unconfigured",
            "delivery_status": "FAILED",
            "confirmed_count": 0,
            "failed_count": 0,
            "recipient_count": 0,
            "details": f"Gracefully suppressed WhatsApp error: {err}",
        }

    response = LiveSessionStartResponse.model_validate(
        {
            "session_id": session.session_id,
            "user_id": session.user_id,
            "user_name": session.user_name,
            "lat": session.lat,
            "lon": session.lon,
            "accuracy": session.accuracy,
            "is_active": session.is_active,
            "updated_at": session.updated_at,
            "tracking_url": tracking_url,
            "whatsapp_delivery": WhatsAppDeliveryReport(**whatsapp_report_dict) if whatsapp_report_dict else None,
        }
    )
    return response


@live_router.post(
    "/live/{session_id}/update",
    response_model=LiveSessionStatusResponse,
    summary="Update live tracking coordinates",
    description="Updates lat, lon, accuracy, and updated_at on an active live tracking session.",
)
def update_live_session(
    session_id: str,
    payload: LiveSessionUpdateRequest,
    db: Session = Depends(get_db),
):
    session = db.query(LiveSession).filter(LiveSession.session_id == session_id).first()
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Live session '{session_id}' not found.",
        )
    if not session.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Live session '{session_id}' has already ended.",
        )

    session.lat = payload.lat
    session.lon = payload.lon
    if payload.accuracy is not None:
        session.accuracy = payload.accuracy
    session.updated_at = datetime.now(timezone.utc)

    db.commit()
    db.refresh(session)
    return session


@live_router.post(
    "/live/{session_id}/stop",
    response_model=LiveSessionStatusResponse,
    summary="Stop live tracking session",
    description="Marks an active live SOS tracking session as ended (is_active = False).",
)
def stop_live_session(
    session_id: str,
    db: Session = Depends(get_db),
):
    session = db.query(LiveSession).filter(LiveSession.session_id == session_id).first()
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Live session '{session_id}' not found.",
        )

    session.is_active = False
    session.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(session)
    return session


@live_router.get(
    "/live/{session_id}/status",
    response_model=LiveSessionStatusResponse,
    summary="Fetch live tracking session status",
    description="Returns current coordinates, accuracy, active state, and updated_at timestamp for polling.",
)
def get_live_session_status(
    session_id: str,
    db: Session = Depends(get_db),
):
    session = db.query(LiveSession).filter(LiveSession.session_id == session_id).first()
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Live session '{session_id}' not found.",
        )
    return session


@track_router.get(
    "/track/{session_id}",
    response_class=HTMLResponse,
    name="track_live_session",
    summary="Public live SOS tracking map page",
    description="Serves a mobile-friendly Leaflet + OpenStreetMap page polling /sos/live/{session_id}/status every 5s.",
)
@track_router.get(
    "/track/{session_id}/",
    response_class=HTMLResponse,
    include_in_schema=False,
)
def track_live_session(
    session_id: str,
    db: Session = Depends(get_db),
):
    session = db.query(LiveSession).filter(LiveSession.session_id == session_id).first()
    if not session:
        return HTMLResponse(
            content="""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tracking Session Not Found</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
    .box { max-width: 420px; background: #1e293b; border: 1px solid rgba(148,163,184,0.2); border-radius: 16px; padding: 28px 22px; }
    h1 { font-size: 20px; margin-bottom: 10px; color: #fca5a5; }
    p { font-size: 14px; color: #cbd5e1; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="box">
    <h1>Live Tracking Link Not Found</h1>
    <p>This SOS tracking link does not exist or has expired.</p>
  </div>
</body>
</html>""",
            status_code=status.HTTP_404_NOT_FOUND,
        )

    return HTMLResponse(content=_format_tracking_html(session), status_code=status.HTTP_200_OK)
