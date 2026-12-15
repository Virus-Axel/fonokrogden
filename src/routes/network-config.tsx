import { createFileRoute } from "@tanstack/react-router";
import { NetworkConfigPage } from "@/features/network-config/NetworkConfigPage";

export const Route = createFileRoute("/network-config")({
  component: NetworkConfigPage,
});
