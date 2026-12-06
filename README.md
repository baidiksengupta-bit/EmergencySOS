cd D:\EmergencySOS; @'
# 🚨 EmergencySOS

**Instant personal safety and emergency response app for Android**, built with **React Native (Expo)** and **FastAPI**.  
EmergencySOS dispatches silent background SMS alerts with live GPS coordinates, streams continuous location updates, locates nearby police stations, and provides one-tap emergency dialing (**112** & **100**).

[![Latest Release](https://img.shields.io/github/v/release/baidiksengupta-bit/EmergencySOS?color=DC2626&label=Download%20APK)](https://github.com/baidiksengupta-bit/EmergencySOS/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Android%208.0%2B-071732?logo=android)](https://github.com/baidiksengupta-bit/EmergencySOS/releases/latest)
[![Frontend](https://img.shields.io/badge/Frontend-React%20Native%20%2F%20Expo-071732?logo=expo)](./frontend)
[![Backend](https://img.shields.io/badge/Backend-FastAPI-071732?logo=fastapi)](./backend)

---

## 📲 Download & Install

* **Official Download Page:** [emergencysos-website.vercel.app](https://emergencysos-website.vercel.app)
* **Direct APK Download (v1.1.2):** [EmergencySOS-v1.1.2.apk](https://github.com/baidiksengupta-bit/EmergencySOS/releases/download/v1.1.2/EmergencySOS-v1.1.2.apk)

### Android Installation & Permission Setup
1. Download **`EmergencySOS-v1.1.2.apk`** on your Android device and tap **Install** (enable *"Install unknown apps"* when prompted).
2. Complete the **First-Launch Safety Setup** by entering your full name, phone number, optional blood group/medical notes, and primary emergency contact.
3. **Enable Automatic Background SMS (Android 13+):**
   * Open phone **Settings** → **Apps** → **EmergencySOS**
   * Tap the **⋮ (three dots)** in the top-right corner → **Allow restricted settings**
   * Open **Permissions** → **SMS** → **Allow**
   * Set **Location** permission to **Allow all the time** for continuous background tracking.

---

## ✨ Key Features

* **Silent Background SOS SMS:** Immediately sends distress SMS messages containing your name, blood group, medical notes, and a live Google Maps link to your saved emergency contacts—even without active mobile data.
* **Live GPS Tracking & Broadcast Preview:** Streams real-time coordinates while active or minimized and displays your live message payload before dispatch.
* **One-Tap Emergency Dialing (112 & 100):** Dedicated quick-dial actions on the home screen for National Emergency (**112**) and Police (**100**).
* **Nearest Police Station Radar:** Interactive map radar highlighting nearby police stations around your current location.
* **Alert History & Audit Log:** Logs triggered and cancelled SOS events locally and syncs incident records with the FastAPI backend.
* **Dual Theme Support:** Switch between **Dark Navy** and **Light White** high-contrast interfaces in **Profile & Settings**.

---

## 🗂️ Repository Structure

```text
EmergencySOS/
├── frontend/          # React Native (Expo) Android application
├── backend/           # FastAPI REST API & incident/profile sync service
├── website/           # Static dark-navy & crimson APK landing page (hosted on Vercel)
└── README.md

1. **Backend authentication:** JWT or OTP verification for mobile users.
2. **Live map tracking:** polyline rendering of breadcrumbs on the map screen.
3. **Push notifications:** connect real FCM credentials in `backend/.env`.
4. **SMS fallback:** automated SMS (e.g. Twilio) when data connectivity is poor.
5. **Real emergency dispatch:** integration with an actual emergency response channel, which would require careful legal and safety review before this app is used outside demonstration.
