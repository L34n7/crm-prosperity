import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { qstash } from "@/lib/qstash/client";

type Confirmacao = {
  phone_number_id: string;
  message_id: string;
  status_meta: string;
  empresa_id?: string | null;
  integracao_whatsapp_id?: string | null;
  campanha_id?: string | null;
  item_id?: string | null;
  log_id?: string | null;
  contato_id?: string | null;
};

export async function registrarConfirmacoesProtocolosDisparo(eventos: Confirmacao[]) {
  if (!eventos.length) return;
  const { error } = await getSupabaseAdmin().rpc("registrar_confirmacoes_disparo_protocolo", { p_eventos: eventos });
  if (error) throw new Error(error.message);
}

export async function agendarProtocolosDisparo(continuacao = false) {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!host || !process.env.QSTASH_TOKEN) return;
  const base = (host.startsWith("http") ? host : `https://${host}`).replace(/\/$/, "");
  try {
    await qstash.publishJSON({
      url: `${base}/api/worker/disparo-protocolos`,
      body: {},
      retries: 5,
      timeout: 60,
      deduplicationId: continuacao ? undefined : `disparo-protocolos-${Math.floor(Date.now()/5000)}`,
      flowControl: { key: "disparo-protocolos", parallelism: 2, rate: 2, period: 1 },
    });
  } catch (error) {
    // The durable outbox remains pending; cron will retry.
    console.error("[DISPARO PROTOCOLOS] Falha QStash:", error);
  }
}

export async function processarProtocolosDisparo() {
  const inicio = Date.now();
  let processados = 0;
  const tamanhoLote = 5;
  while (processados < 10 && Date.now() - inicio < 20_000) {
    const limite = Math.min(tamanhoLote, 10 - processados);
    const { data, error } = await getSupabaseAdmin().rpc("materializar_lote_protocolos_disparo", {
      p_limite: limite,
    });
    if (error) throw new Error(error.message);

    const processadosNoLote = Number(data ?? 0);
    if (processadosNoLote <= 0) break;

    processados += processadosNoLote;
    if (processadosNoLote < limite) break;
  }
  if (processados >= 10 || Date.now() - inicio >= 20_000) await agendarProtocolosDisparo(true);
  return processados;
}
