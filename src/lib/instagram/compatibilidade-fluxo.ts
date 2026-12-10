// Contrato compartilhado pelo editor React Flow e pelo executor Instagram.
// Apenas os nós efetivamente executados pela API oficial recebem suporte.
export const TIPOS_NO_INSTAGRAM_SUPORTADOS = new Set([
  "inicio", "enviar_texto", "enviar_imagem", "enviar_video", "enviar_audio",
  "enviar_arquivo", "encerrar", "pergunta_opcoes", "enviar_botoes",
  "pergunta_livre_ia", "capturar_resposta", "avaliacao", "transferir_setor",
  "botao_redirect", "interpretar_arquivo_ia", "consultar_estoque",
  "consultar_cliente", "solicitar_cobranca", "desbloqueio_confianca",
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
    if (!/\.(m4a|mp4|mp3|ogg|oga|opus|webm|wav|aac)$/.test(url)) {
      return "Áudio no Instagram aceita M4A/AAC ou arquivos que possam ser convertidos (MP3, OGG, WebM e WAV).";
    }
  }
  return null;
}


// Erros de configuração devem aparecer na validação do fluxo, e não como
// marca de incompatibilidade: Pergunta é suportada no Instagram.
export function validarConfiguracaoInterativaInstagram(
  tipo: string, configuracao: unknown,
): string | null {
  const cfg = configuracao && typeof configuracao === "object" && !Array.isArray(configuracao)
    ? configuracao as Record<string, unknown> : {};
  if (tipo !== "pergunta_opcoes" && tipo !== "enviar_botoes") return null;
  const pergunta = String(cfg.mensagem || "").trim();
  if (!pergunta) return "Informe o texto da pergunta.";
  const limiteMensagem = tipo === "enviar_botoes" ? 640 : 1000;
  if (pergunta.length > limiteMensagem) return "A pergunta no Instagram deve ter até " + limiteMensagem + " caracteres.";
  const raw = tipo === "enviar_botoes" ? cfg.botoes : cfg.opcoes;
  if (tipo === "pergunta_opcoes" && (!Array.isArray(raw) || raw.length === 0)) {
    return null; // resposta livre com caminhos por condição
  }
  const limite = tipo === "enviar_botoes" ? 3 : 13;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > limite) {
    return "O Instagram exige de 1 a " + limite + " opções neste formato.";
  }
  const ids = new Set<string>();
  const titulos = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "Opção inválida.";
    const opcao = item as Record<string, unknown>;
    const id = String(opcao.id || opcao.valor || "").trim().toLocaleLowerCase("pt-BR");
    const titulo = String(opcao.titulo || "").trim().toLocaleLowerCase("pt-BR");
    const limiteTitulo = tipo === "pergunta_opcoes" ? 30 : 20;
    if (!id || id.length > 1000 || !titulo || titulo.length > limiteTitulo ||
        ids.has(id) || titulos.has(titulo)) {
      return "Preencha IDs e textos únicos nas opções; títulos de até " + limiteTitulo + " caracteres.";
    }
    ids.add(id);
    titulos.add(titulo);
  }
  return null;
}
