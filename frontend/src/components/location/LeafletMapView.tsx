import React, { useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import type { WebViewMessageEvent, WebViewProps } from 'react-native-webview';
import { NearbyEmergencyService } from '../../services/api';

type NativeWebViewHandle = {
  injectJavaScript: (script: string) => void;
};

let NativeWebViewComponent: React.ComponentType<
  WebViewProps & { ref?: React.Ref<NativeWebViewHandle> }
> | null = null;

if (Platform.OS !== 'web') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('react-native-webview');
    NativeWebViewComponent = mod.WebView || mod.default || null;
  } catch (err) {
    console.warn('[LeafletMapView] react-native-webview unavailable:', err);
  }
}

export interface LatLngPoint {
  latitude: number;
  longitude: number;
}

interface LeafletMapViewProps {
  latitude: number;
  longitude: number;
  address?: string;
  services: NearbyEmergencyService[];
  selectedServiceId?: string | null;
  routeCoordinates: LatLngPoint[];
  breadcrumbCoordinates: LatLngPoint[];
  onSelectFacility?: (facilityId: string) => void;
}

const LEAFLET_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link
    rel="stylesheet"
    href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"
    crossorigin=""
  />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #map { width: 100%; height: 100%; background: #0f172a; }
    .user-pin {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #2563EB;
      border: 3px solid #FFFFFF;
      box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.28), 0 2px 8px rgba(0,0,0,0.45);
    }
    .facility-pin {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      border: 2.5px solid #FFFFFF;
      color: #FFFFFF;
      font-family: sans-serif;
      font-size: 12px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0,0,0,0.45);
    }
    .facility-pin.police { background: #2563EB; }
    .facility-pin.hospital { background: #DC2626; }
    .facility-pin.selected {
      transform: scale(1.22);
      box-shadow: 0 0 0 5px rgba(250, 204, 21, 0.55), 0 4px 12px rgba(0,0,0,0.55);
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" crossorigin=""></script>
  <script>
    (function () {
      var map = L.map("map", { zoomControl: true }).setView([37.78825, -122.4324], 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap"
      }).addTo(map);

      var userIcon = L.divIcon({
        className: "",
        html: '<div class="user-pin"></div>',
        iconSize: [18, 18],
        iconAnchor: [9, 9]
      });

      var userMarker = null;
      var serviceLayer = L.layerGroup().addTo(map);
      var routeLayer = null;
      var breadcrumbLayer = null;
      var lastCenteredKey = "";
      var lastRouteKey = "";

      window.__updateMapState = function (state) {
        if (!state || typeof state.latitude !== "number" || typeof state.longitude !== "number") {
          return;
        }

        var userLatLng = [state.latitude, state.longitude];
        if (!userMarker) {
          userMarker = L.marker(userLatLng, { icon: userIcon, zIndexOffset: 500 }).addTo(map);
          userMarker.bindPopup("<b>Your Location</b>");
        } else {
          userMarker.setLatLng(userLatLng);
        }

        var centerKey = state.latitude.toFixed(3) + "," + state.longitude.toFixed(3);
        if (centerKey !== lastCenteredKey && (!state.routeCoordinates || state.routeCoordinates.length === 0)) {
          lastCenteredKey = centerKey;
          map.setView(userLatLng, 14, { animate: true });
        }

        serviceLayer.clearLayers();
        var services = Array.isArray(state.services) ? state.services : [];
        for (var i = 0; i < services.length; i++) {
          (function (svc) {
            var isPolice = svc.category === "police";
            var isSelected = state.selectedServiceId && svc.id === state.selectedServiceId;
            var iconHtml =
              '<div class="facility-pin ' +
              (isPolice ? "police" : "hospital") +
              (isSelected ? " selected" : "") +
              '">' +
              (isPolice ? "P" : "+") +
              "</div>";
            var pinIcon = L.divIcon({
              className: "",
              html: iconHtml,
              iconSize: [26, 26],
              iconAnchor: [13, 13]
            });
            var m = L.marker([svc.latitude, svc.longitude], { icon: pinIcon });
            m.bindTooltip(svc.name + " (" + Number(svc.distance_km || 0).toFixed(2) + " km)");
            m.on("click", function () {
              if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: "SELECT_FACILITY", id: svc.id }));
              }
            });
            m.addTo(serviceLayer);
          })(services[i]);
        }

        if (breadcrumbLayer) {
          map.removeLayer(breadcrumbLayer);
          breadcrumbLayer = null;
        }
        var breadcrumbs = Array.isArray(state.breadcrumbCoordinates) ? state.breadcrumbCoordinates : [];
        if (breadcrumbs.length > 1) {
          breadcrumbLayer = L.polyline(
            breadcrumbs.map(function (p) { return [p.latitude, p.longitude]; }),
            { color: "#F59E0B", weight: 5, opacity: 0.9 }
          ).addTo(map);
        }

        if (routeLayer) {
          map.removeLayer(routeLayer);
          routeLayer = null;
        }
        var route = Array.isArray(state.routeCoordinates) ? state.routeCoordinates : [];
        if (route.length > 1) {
          var latLngs = route.map(function (p) { return [p.latitude, p.longitude]; });
          routeLayer = L.polyline(latLngs, { color: "#DC2626", weight: 4, opacity: 0.92 }).addTo(map);
          var routeKey = (state.selectedServiceId || "") + ":" + route.length;
          if (routeKey !== lastRouteKey) {
            lastRouteKey = routeKey;
            try {
              map.fitBounds(routeLayer.getBounds(), { padding: [36, 36], animate: true });
            } catch (_e) {}
          }
        }
      };
    })();
  </script>
</body>
</html>`;

export const LeafletMapView: React.FC<LeafletMapViewProps> = React.memo(
  ({
    latitude,
    longitude,
    address,
    services,
    selectedServiceId,
    routeCoordinates,
    breadcrumbCoordinates,
    onSelectFacility,
  }) => {
    const webViewRef = useRef<NativeWebViewHandle | null>(null);

    const serializedState = useMemo(
      () =>
        JSON.stringify({
          latitude,
          longitude,
          address: address || '',
          services: services.map((s) => ({
            id: s.id,
            name: s.name,
            category: s.category,
            latitude: s.latitude,
            longitude: s.longitude,
            distance_km: s.distance_km,
          })),
          selectedServiceId: selectedServiceId || null,
          routeCoordinates,
          breadcrumbCoordinates,
        }),
      [
        latitude,
        longitude,
        address,
        services,
        selectedServiceId,
        routeCoordinates,
        breadcrumbCoordinates,
      ]
    );

    const pushStateToMap = () => {
      if (!webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `if (window.__updateMapState) { window.__updateMapState(${serializedState}); } true;`
      );
    };

    useEffect(() => {
      pushStateToMap();
    }, [serializedState]);

    const handleMessage = (event: WebViewMessageEvent) => {
      try {
        const parsed = JSON.parse(event.nativeEvent.data);
        if (parsed?.type === 'SELECT_FACILITY' && parsed.id && onSelectFacility) {
          onSelectFacility(String(parsed.id));
        }
      } catch {
        // Ignore malformed bridge messages
      }
    };

    if (Platform.OS === 'web' || !NativeWebViewComponent) {
      return null;
    }

    const WebViewEl = NativeWebViewComponent;

    return (
      <View style={styles.container}>
        <WebViewEl
          ref={webViewRef}
          source={{ html: LEAFLET_HTML }}
          style={styles.webview}
          originWhitelist={['*']}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          nestedScrollEnabled={true}
          onLoadEnd={pushStateToMap}
          onMessage={handleMessage}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#0f172a',
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});
