import { MapContainer, TileLayer, Marker, Popup, AttributionControl } from "react-leaflet";
import { Icon } from "leaflet";
import markerIconUrl from "leaflet/dist/images/marker-icon.png";
import markerIconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import markerShadowUrl from "leaflet/dist/images/marker-shadow.png";
import { useEffect, useState } from "react";

const markerIcon = new Icon({
  iconUrl: markerIconUrl,
  iconRetinaUrl: markerIconRetinaUrl,
  shadowUrl: markerShadowUrl,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

type Props = {
  lat: number;
  lon: number;
  title: string;
};

export default function MapView({ lat, lon, title }: Props) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
  }, []);

  if (!ready) {
    return <div className="w-full h-full bg-gray-100" />;
  }

  return (
    <MapContainer
      center={[lat, lon]}
      zoom={4}
      style={{ height: "100%", width: "100%" }}
      scrollWheelZoom={false}
      key={`${lat}-${lon}`}
      attributionControl={false}
    >
      <AttributionControl
        position="bottomright"
        prefix={false}
      />
      <TileLayer
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />

      <Marker position={[lat, lon]} icon={markerIcon}>
        <Popup>{title}</Popup>
      </Marker>
    </MapContainer>
  );
}