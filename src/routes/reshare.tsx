import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useResumeStore } from "@/store/useResumeStore";
import { APP_VERSION, UPSTREAM_VERSION } from "@/lib/app-version";

const versionLine = `版本 ${APP_VERSION} · 基于上游 Magic Resume v${UPSTREAM_VERSION}`;

// Reshare admin: single-admin login, save editor resumes to D1, manage shares.
export const Route = createFileRoute("/reshare")({ component: ReshareAdmin });

interface ResumeItem { id: string; title: string; templateId: string | null; updatedAt: number }
interface ShareItem { token: string; resumeId: string; label: string; hasPassword: boolean;
  expiresAt: number | null; revoked: boolean; url: string }

function ReshareAdmin() {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [resumes, setResumes] = useState<ResumeItem[]>([]);
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [message, setMessage] = useState("");
  const navigate = useNavigate();
  const addResume = useResumeStore((s) => s.addResume);
  const activeResume = useResumeStore((s) => s.activeResume);
  const allResumes = useResumeStore((s) => s.resumes);

  const refresh = useCallback(async () => {
    const s = await fetch("/api/reshare/session").then((r) => r.json()).catch(() => ({}));
    setAdmin(!!s.admin);
    if (s.admin) {
      const r = await fetch("/api/reshare/resumes").then((x) => x.json()).catch(() => ({}));
      const sh = await fetch("/api/reshare/shares").then((x) => x.json()).catch(() => ({}));
      setResumes(r.resumes || []); setShares(sh.shares || []);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  if (admin === null) return <div style={{ padding: 40 }}>加载中…</div>;
  if (!admin) {
    return (
      <div style={{ padding: 40, display: "flex", justifyContent: "center" }}>
        <form onSubmit={async (e) => {
          e.preventDefault();
          const res = await fetch("/api/reshare/login", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password }),
          });
          if (res.ok) void refresh(); else setMessage("密码不正确或尝试过多");
        }} style={{ display: "grid", gap: 12, width: 280 }}>
          <div>Reshare 管理员登录</div>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="管理员密码" style={{ padding: 10, border: "1px solid #ccc", borderRadius: 8 }} />
          {message && <div style={{ color: "#c00" }}>{message}</div>}
          <button type="submit" style={{ padding: 10, borderRadius: 8 }}>登录</button>
          <div style={{ fontSize: 12, opacity: 0.6, textAlign: "center" }}>{versionLine}</div>
        </form>
      </div>
    );
  }

  const saveResume = async (resume: unknown) => {
    const res = await fetch("/api/reshare/resumes", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resume }),
    });
    setMessage(res.ok ? "已保存到 D1" : "保存失败");
    void refresh();
  };
  const loadIntoEditor = async (resumeId: string) => {
    const res = await fetch(`/api/reshare/resumes/${encodeURIComponent(resumeId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.resume) { setMessage("载入失败"); return; }
    addResume(data.resume);
    void navigate({ to: "/app/workbench/$id", params: { id: data.resume.id } });
  };
  const createShare = async (resumeId: string) => {
    const pw = window.prompt("分享密码（留空为无密码）") || undefined;
    const days = window.prompt("有效天数（留空为不过期）");
    const res = await fetch("/api/reshare/shares", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resumeId, password: pw,
        ttlSec: days ? Number(days) * 86400 : undefined }),
    });
    const data = await res.json().catch(() => ({}));
    setMessage(res.ok ? `分享链接：${data.share.url}` : "创建分享失败");
    void refresh();
  };

  return (
    <div style={{ padding: 32, maxWidth: 880, margin: "0 auto", display: "grid", gap: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontSize: 22 }}>Reshare 管理</h1>
        <button onClick={async () => { await fetch("/api/reshare/logout", { method: "POST" }); void refresh(); }}>退出</button>
      </div>
      {message && <div>{message}</div>}
      <section>
        <h2>编辑器里的简历（本地）</h2>
        {Object.values(allResumes).map((r) => (
          <div key={r.id} style={{ display: "flex", gap: 12, padding: "6px 0" }}>
            <span style={{ flex: 1 }}>{r.title}{activeResume?.id === r.id ? "（当前）" : ""}</span>
            <button onClick={() => void saveResume(r)}>保存到 D1</button>
          </div>
        ))}
      </section>
      <section>
        <h2>D1 里的简历</h2>
        {resumes.map((r) => (
          <div key={r.id} style={{ display: "flex", gap: 12, padding: "6px 0" }}>
            <span style={{ flex: 1 }}>{r.title}</span>
            <button onClick={() => void loadIntoEditor(r.id)}>载入编辑器</button>
            <button onClick={() => void createShare(r.id)}>新建分享</button>
            <button onClick={async () => {
              await fetch(`/api/reshare/resumes/${encodeURIComponent(r.id)}`, { method: "DELETE" });
              void refresh();
            }}>删除</button>
          </div>
        ))}
        {resumes.length === 0 && <div>暂无，先把编辑器里的简历保存进来</div>}
      </section>
      <section>
        <h2>分享</h2>
        {shares.map((s) => (
          <div key={s.token} style={{ display: "flex", gap: 12, padding: "6px 0", opacity: s.revoked ? 0.5 : 1 }}>
            <a href={s.url} style={{ flex: 1, wordBreak: "break-all" }}>{s.url}</a>
            <span>{s.hasPassword ? "有密码" : "无密码"}{s.revoked ? " · 已撤销" : ""}</span>
            {!s.revoked && <button onClick={async () => {
              await fetch(`/api/reshare/shares/${s.token}/revoke`, { method: "POST" });
              void refresh();
            }}>撤销</button>}
          </div>
        ))}
        {shares.length === 0 && <div>暂无分享</div>}
      </section>
      <div style={{ fontSize: 12, opacity: 0.6 }}>{versionLine}</div>
    </div>
  );
}
