export class ApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

let csrfToken: string | null = null;
export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export function emitDbResetState(resetting: boolean) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("codeon:db-reset", { detail: { resetting } }));
  }
}

export function emitAdminUnauthorized(detail: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("codeon:admin-unauthorized", { detail: { detail } }));
  }
}

export async function apiFetch<T>(
  url: string,
  options: RequestInit & { captureSession?: string; displayToken?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has("Content-Type") && options.method && options.method !== "GET") {
    headers.set("Content-Type", "application/json");
  }
  if (csrfToken && options.method && options.method !== "GET") {
    headers.set("X-CSRF-Token", csrfToken);
  }
  if (options.captureSession) {
    headers.set("X-Capture-Session", options.captureSession);
  }
  if (options.displayToken) {
    headers.set("X-Display-Token", options.displayToken);
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    let detail = `요청 오류 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      if (res.status === 503 && data?.resetting) {
        emitDbResetState(true);
      }
    } catch {
      // ignore
    }
    if (res.status === 401 && url.startsWith("/api/admin/")) {
      emitAdminUnauthorized(detail);
    }
    throw new ApiError(res.status, detail);
  }

  const ct = res.headers.get("Content-Type") || "";
  if (ct.includes("application/json")) {
    return (await res.json()) as T;
  }
  return (await res.blob()) as unknown as T;
}

export function formatSecondsKo(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "확인 불가";
  if (sec < 60) return `약 ${sec}초`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `약 ${m}분 ${s}초` : `약 ${m}분`;
}
