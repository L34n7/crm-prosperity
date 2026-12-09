import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/whatsapp/disparos/relatorio": [
      "./public/android-chrome-192x192.png",
    ],
    "/api/mensagens/media": [
      "./node_modules/ffmpeg-static/ffmpeg",
    ],
    "/api/webhooks/instagram": [
      "./node_modules/ffmpeg-static/ffmpeg",
    ],
    "/api/worker/processar-agente-ia": [
      "./node_modules/ffmpeg-static/ffmpeg",
    ],
  },
  async redirects() {
    return [
      {
        source: "/r/kamila-calcados",
        destination: "https://chat.whatsapp.com/IF06d3w7N4z73WmnZWYQXp",
        permanent: false,
      },
      {
        source: "/site",
        destination: "/",
        permanent: true,
      },
      {
        source: "/configuracoes",
        destination: "/configuracoes-gerais",
        permanent: false,
      },
      {
        source: "/usuarios/:path*",
        destination: "/configuracoes/usuarios/:path*",
        permanent: false,
      },
      {
        source: "/empresas/:path*",
        destination: "/configuracoes/empresas/:path*",
        permanent: false,
      },
      {
        source: "/auditoria/:path*",
        destination: "/configuracoes/auditoria/:path*",
        permanent: false,
      },
      {
        source: "/configuracoes/templates-whatsapp/:path*",
        destination: "/templates-whatsapp/:path*",
        permanent: false,
      },
      {
        source: "/configuracoes/whatsapp/perfil/:path*",
        destination: "/perfil-whatsapp/:path*",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
