import path from "node:path";

// No bundle da Vercel, ffmpeg-static pode expor /ROOT/node_modules/... em vez
// do caminho real. O placeholder ROOT representa a raiz do aplicativo.
export function normalizarCaminhoBinarioFfmpeg(resolvido: string, raizApp: string): string {
  const valor = String(resolvido || "").trim();
  if (!valor) throw new Error("FFmpeg indisponível.");
  const normalizado = valor.replace(/\\/g, "/");
  if (/^\/?ROOT\//i.test(normalizado)) {
    return path.resolve(raizApp, normalizado.replace(/^\/?ROOT\//i, ""));
  }
  return valor;
}
