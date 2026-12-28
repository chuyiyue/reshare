import { createFileRoute } from "@tanstack/react-router";
import { handleReshareApi } from "@/lib/server/reshare/api";

const handler = ({ request, params }: { request: Request; params: { _splat?: string } }) =>
  handleReshareApi(request, params._splat || "");

export const Route = createFileRoute("/api/reshare/$")({
  server: { handlers: { GET: handler, POST: handler, DELETE: handler, PUT: handler, PATCH: handler } },
});
