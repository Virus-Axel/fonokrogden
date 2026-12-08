import { MapContainer, TileLayer, Marker, Popup, AttributionControl } from "react-leaflet";
import { useEffect, useState } from "react";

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
      zoom={5}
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

      <Marker position={[lat, lon]}>
        <Popup>{title}</Popup>
      </Marker>
    </MapContainer>
  );
}