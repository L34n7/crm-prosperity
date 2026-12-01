// Contrato compartilhado pelo editor React Flow e pelo executor Instagram.
// Apenas os nós efetivamente executados pela API oficial recebem suporte.
export const TIPOS_NO_INSTAGRAM_SUPORTADOS = new Set([
  "inicio", "enviar_texto", "enviar_imagem", "enviar_video", "enviar_audio",
  "enviar_arquivo", "encerrar", "pergunta_opcoes", "enviar_botoes",
  "pergunta_livre_ia", "capturar_resposta", "avaliacao", "transferir_setor",
  "botao_redirect", "interpretar_arquivo_ia", "consultar_estoque",
  "agenda_buscar_agendamento", "agenda_escolher_horario",
  "agenda_criar_agendamento", "agenda_remarcar_agendamento",
  "agenda_cancelar_agendamento",
]);

export const AVISO_INSTAGRAM_NAO_SUPORTADO =
  "Esta funcionalidade não funciona no Instagram. O fluxo do Instagram para neste bloco; no WhatsApp o comportamento permanece inalterado.";

export function escopoInstagramDoFluxo(configuracao: unknown): string[] {
  if (!configuracao || typeof configuracao !== "object" || Array.isArray(configuracao)) return [];
  const escopo = (configuracao as Record<string, unknown>).integracoes_instagram;
  if (!escopo || typeof escopo !== "object" || Array.isArray(escopo)) return [];
  const ids = (escopo as Record<string, unknown>).ids;
  return Array.isArray(ids)
    ? [...new Set(ids.filter((item): item is string => typeof item === "string" && item.length > 0))]
    : [];
}

export function fluxoPermiteInstagram(configuracao: unknown, integracaoId: string) {
  return escopoInstagramDoFluxo(configuracao).includes(integracaoId);
}

export function motivoNoInstagramIncompativel(
  tipo: string, configuracao?: unknown, delaySegundos?: number | null
): string | null {
  if (Number(delaySegundos || 0) > 3) {
    return "O Instagram aceita nesta fase até 3 segundos de atraso por bloco. Reduza o delay para que o fluxo possa executar neste canal.";
  }
  if (!TIPOS_NO_INSTAGRAM_SUPORTADOS.has(tipo)) {
    return AVISO_INSTAGRAM_NAO_SUPORTADO;
  }
  if (tipo === "pergunta_opcoes" || tipo === "enviar_botoes") {
    const cfg = configuracao && typeof configuracao === "object" && !Array.isArray(configuracao)
      ? configuracao as Record<string, unknown> : {};
    const pergunta = String(cfg.mensagem || "").trim();
    const limite = tipo === "enviar_botoes" ? 3 : 13;
    const limiteTexto = tipo === "enviar_botoes" ? 640 : 1000;
    if (!pergunta || pergunta.length > limiteTexto) {
      return "A mensagem deste nó no Instagram deve ter até " + limiteTexto + " caracteres.";
    }
    const raw = tipo === "enviar_botoes" ? cfg.botoes : cfg.opcoes;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > limite) {
      return "O Instagram exige de 1 a " + limite + " opções neste bloco.";
    }
    const ids = new Set<string>();
    const titulos = new Set<string>();
    for (const opcao of raw) {
      if (!opcao || typeof opcao !== "object" || Array.isArray(opcao)) {
        return "Preencha os IDs e textos de todas as opções do Instagram.";
      }
      const o = opcao as Record<string, unknown>;
      const valor = String(o.valor || o.id || "").trim();
      const titulo = String(o.titulo || "").trim();
      const idNormalizado = valor.toLocaleLowerCase("pt-BR");
      const tituloNormalizado = titulo.toLocaleLowerCase("pt-BR");
      if (!valor || valor.length > 1000 || !titulo || titulo.length > 20 ||
          ids.has(idNormalizado) || titulos.has(tituloNormalizado)) {
        return "Cada opção do Instagram exige ID e título únicos, com título de até 20 caracteres.";
      }
      ids.add(idNormalizado);
      titulos.add(tituloNormalizado);
    }
  }
  if (tipo === "enviar_arquivo") {
    const cfg = configuracao && typeof configuracao === "object"
      ? configuracao as Record<string, unknown> : {};
    const url = String(cfg.midia_url || cfg.arquivo_url || "").split("?")[0].toLowerCase();
    if (!url.endsWith(".pdf")) {
      return "O Instagram permite o envio de PDF nesse bloco. Selecione um PDF para ativá-lo nesse canal.";
    }
  }
  if (tipo === "botao_redirect") {
    const cfg = configuracao && typeof configuracao === "object" && !Array.isArray(configuracao)
      ? configuracao as Record<string, unknown> : {};
    const mensagem = String(cfg.mensagem || "").trim();
    const botao = String(cfg.botao_texto || "Acessar").trim();
    if (!mensagem || mensagem.length > 640 || !botao || botao.length > 20) {
      return "O Redirect do Instagram exige mensagem de até 640 caracteres e botão de até 20.";
    }
    try {
      const url = new URL(String(cfg.url || "").trim());
      if (url.protocol !== "https:" || !url.hostname) {
        return "O Redirect do Instagram exige URL HTTPS válida.";
      }
    } catch {
      return "O Redirect do Instagram exige URL HTTPS válida.";
    }
  }
    if (tipo === "enviar_audio") {
    const cfg = configuracao && typeof configuracao === "object"
      ? configuracao as Record<string, unknown> : {};
    const url = String(cfg.midia_url || cfg.url || "").split("?")[0].toLowerCase();
    if (!url.endsWith(".m4a") && !url.endsWith(".mp4")) {
      return "Áudio no Instagram requer mídia M4A/AAC. O arquivo atual não é compatível; este bloco não será executado nesse canal.";
    }
  }
  return null;
}
