export class ApiError extends Error {
  constructor(status, data) {
    const err = data?.error;
    const message = err && typeof err === "object" ? (err.message || "请求失败") : (err || "请求失败");
    super(message);
    this.status = status;
    this.code = err && typeof err === "object" ? err.code : "";
    this.data = data;
  }
}

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    location.href = "/login";
    throw new ApiError(401, data);
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
