import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import ResumeTemplateComponent from "@/components/templates";
import { DEFAULT_TEMPLATES } from "@/config";
import type { ResumeData } from "@/types/resume";

// Public share page (legacy Reshare /s/:token). Root never shows a resume;
// visitors only reach one through an independent share token.
export const Route = createFileRoute("/s/$token")({
  component: SharePage,
});

type State =
  | { kind: "loading" }
  | { kind: "password" }
  | { kind: "gone"; message: string }
  | { kind: "ok"; resume: ResumeData };

function SharePage() {
  const { token } = Route.useParams();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    const res = await fetch(`/api/reshare/public/${token}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.resume) setState({ kind: "ok", resume: data.resume });
    else if (data.state === "password") setState({ kind: "password" });
    else setState({ kind: "gone", message: "这份分享不存在、已撤销或已过期" });
  };
  useEffect(() => { void load(); }, [token]);

  const template = useMemo(() => {
    if (state.kind !== "ok") return DEFAULT_TEMPLATES[0];
    return DEFAULT_TEMPLATES.find((t) => t.id === state.resume.templateId) || DEFAULT_TEMPLATES[0];
  }, [state]);

  if (state.kind === "loading") return <div style={{ padding: 40, textAlign: "center" }}>加载中…</div>;
  if (state.kind === "gone") return <div style={{ padding: 40, textAlign: "center" }}>{state.message}</div>;
  if (state.kind === "password") {
    return (
      <div style={{ padding: 40, display: "flex", justifyContent: "center" }}>
        <form onSubmit={async (e) => {
          e.preventDefault();
          const res = await fetch(`/api/reshare/public/${token}`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password }),
          });
          if (res.ok) void load();
          else setError("密码不正确");
        }} style={{ display: "grid", gap: 12, width: 280 }}>
          <div>这份简历需要密码</div>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="访问密码" style={{ padding: 10, border: "1px solid #ccc", borderRadius: 8 }} />
          {error && <div style={{ color: "#c00" }}>{error}</div>}
          <button type="submit" style={{ padding: 10, borderRadius: 8 }}>打开简历</button>
        </form>
      </div>
    );
  }
  return (
    <div style={{ background: "#f3f4f6", minHeight: "100vh", padding: "24px 12px" }}>
      <div style={{ maxWidth: 820, margin: "0 auto", background: "#fff", boxShadow: "0 2px 16px rgba(0,0,0,.08)" }}>
        <ResumeTemplateComponent data={state.resume} template={template} />
      </div>
    </div>
  );
}
