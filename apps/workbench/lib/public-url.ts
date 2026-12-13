export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");

export function publicUrl(path: string) {
  return BASE_PATH + (path.startsWith("/") ? path : "/" + path);
}
