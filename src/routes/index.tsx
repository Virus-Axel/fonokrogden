import { createFileRoute } from "@tanstack/react-router";
import App from "../components/Page";

export const Route = createFileRoute("/")({
  component: App,
});