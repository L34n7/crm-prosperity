"use client";

import Link from "next/link";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  BookOpen,
  CheckCircle2,
  Copy,
  Loader2,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  ferramentaPermitidaParaNicho,
  filtrarFerramentasPorNicho,
  type ContextoNichoFerramenta,
} from "@/lib/agentes-ia/ferramentas-por-nicho";
import HorarioAtendimentoEditor from "@/components/agentes-ia/HorarioAtendimentoEditor";
import { FUSOS_HORARIOS_AMERICA_LATINA } from "@/lib/agentes-ia/horario-atendimento";
import { normalizarJanelaEnvioFollowup } from "@/lib/agentes-ia/followup-ciclo";
import AgenteTesteModal from "./components/AgenteTesteModal";
import LeituraArquivoFerramentaModal from "./components/LeituraArquivoFerramentaModal";
import ConhecimentoEditorModal from "./components/ConhecimentoEditorModal";
import MateriaisVinculadosEditor from "./components/MateriaisVinculadosEditor";
import type { MaterialVinculado } from "@/lib/agentes-ia/materiais-config";
import TipoAgendamentoFerramentaSelect from "./components/TipoAgendamentoFerramentaSelect";
import FollowupInatividadeEditor from "./components/FollowupInatividadeEditor";
import DelayDinamicoEditor from "./components/DelayDinamicoEditor";
import { normalizarDelayDinamico } from "@/lib/agentes-ia/delay-dinamico";
import { OPCOES_TAMANHO_MENSAGENS, normalizarTamanhoMensagens } from "@/lib/agentes-ia/tamanho-mensagens";
import {
  MAX_ENCERRAMENTO_INATIVIDADE_MINUTOS,
  MIN_ENCERRAMENTO_INATIVIDADE_MINUTOS,
  normalizarEncerramentoInatividadeAgente,
} from "@/lib/agentes-ia/encerramento-inatividade-config";
import CotacaoPosCotacaoEditor from "./components/CotacaoPosCotacaoEditor";
import CotacaoPlanosFerramentaEditor from "./components/CotacaoPlanosFerramentaEditor";
import {
  erroValidacaoFollowupInatividade,
  normalizarFollowupInatividade,
} from "@/lib/agentes-ia/followup-config";
import {
  normalizarModoExecucaoAgendamento,
  type ModoExecucaoAgendamento,
} from "@/lib/agentes-ia/modo-agendamento";
import styles from "./page.module.css";

type ModoAtendimento = "economico" | "geral" | "por_fluxo";
type FallbackTipo = "fluxo" | "transferir_humano" | "nenhum";
type CondicaoGatilho = "exata" | "inicia_com" | "contem" | "regex";
type EstrategiaTransferencia =
  | "fila_setor"
  | "atendente_especifico"
  | "rodizio_aleatorio"
  | "menos_conversas";
type NivelConsumo = "ideal" | "atencao" | "alto";

type Ferramenta = {
  id?: string;
  tipo: string;
  ativo: boolean;
  config_json: Record<string, unknown>;
};

type Conhecimento = {
  id: string;
  titulo: string;
  categoria?: string | null;
  conteudo: string;
  palavras_chave?: string[];
  prioridade?: number;
  ativo?: boolean;
};

type GatilhoAgente = {
  id?: string;
  tipo_gatilho: "palavra_chave";
  valor: string;
  condicao: CondicaoGatilho;
  ativo: boolean;
};

type TransferenciaFallback = {
  escopo_fila: "setor" | "geral";
  setor_id: string | null;
  estrategia_transferencia: EstrategiaTransferencia;
  atendente_id: string | null;
  incluir_administradores_distribuicao: boolean;
  mensagem: string;
  mensagem_pre_transferencia?: string;
  mensagem_pos_transferencia?: string;
};

type RegraConsumo = {
  amarelo: number;
  vermelho: number;
  unidade: "caracteres" | "mensagens";
  ideal: string;
  atencao: string;
  alto: string;
};

type Agente = {
  id: string;
  nome: string;
  descricao?: string | null;
  status: "ativo" | "inativo" | "rascunho";
  modelo: string;
  prompt_sistema: string;
  tom_voz?: string | null;
  instrucoes?: string | null;
  max_mensagens_contexto: number;
  debounce_ms: number;
  modo_atendimento: ModoAtendimento;
  fluxos_ids?: string[];
  fallback_exclusivo?: boolean;
  gatilhos?: GatilhoAgente[];
  fallback_tipo: FallbackTipo;
  fallback_fluxo_id?: string | null;
  fallback_transferencia_json?: TransferenciaFallback;
  fallback_sem_contingencia_aceito?: boolean;
  integracoes_whatsapp_ids?: string[];
  integracoes_instagram_ids?: string[];
  atende_whatsapp?: boolean;
  horarios?: unknown;
  metadata_json?: Record<string, unknown>;
  ferramentas: Ferramenta[];
  conhecimentos: Conhecimento[];
};

type OpcaoIntegracao = {
  id: string;
  nome_conexao?: string | null;
  numero?: string | null;
  phone_number_display_name?: string | null;
  verified_name?: string | null;
  status?: string | null;
};

type OpcaoInstagram = { id:string; nome_conexao?:string|null; username?:string|null; status?:string|null; };
type OpcaoIntegracaoCliente = { id:string; nome:string; tipo:string; padrao?:boolean; };
type Opcao = { id: string; nome: string };
type OpcaoAgenda = {
  id: string;
  nome: string;
  timezone?: string | null;
  duracao_minutos?: number | null;
};
type OpcaoGrupoDistribuicao = {
  id: string;
  nome: string;
  estrategia: "rodizio" | "menor_carga" | "primeiro_disponivel";
  agenda_ids: string[];
};
type OpcaoAtendente = {
  id: string;
  nome?: string | null;
  email?: string | null;
  setor_ids?: string[];
};

type RespostaLista = {
  ok: boolean;
  agentes: Agente[];
  cotacao_configuracao?: {pronta:boolean;pendencias:string[]};
  opcoes: {
    integracoes: OpcaoIntegracao[];
    integracoes_instagram?: OpcaoInstagram[];
    fluxos: Opcao[];
    setores: Opcao[];
    agendas: OpcaoAgenda[];
    grupos_distribuicao: OpcaoGrupoDistribuicao[];
    atendentes: OpcaoAtendente[];
    integracoes_clientes?: OpcaoIntegracaoCliente[];
  };
  error?: string;
};

type RespostaNicho = {
  ok: boolean;
  nicho: ContextoNichoFerramenta | null;
  error?: string;
};

const LIMITE_CARACTERISTICAS = 5;
const MENSAGEM_TRANSFERENCIA_PADRAO =
  "Aguarde que um dos nossos atendentes já vai te responder...";
const TRANSFERENCIA_PADRAO: TransferenciaFallback = {
  escopo_fila: "geral",
  setor_id: null,
  estrategia_transferencia: "fila_setor",
  atendente_id: null,
  incluir_administradores_distribuicao: false,
  mensagem: MENSAGEM_TRANSFERENCIA_PADRAO,
};

const CARACTERISTICAS_SUGERIDAS = [
  "Alegre",
  "Carismático",
  "Empático",
  "Objetivo",
  "Profissional",
  "Acolhedor",
  "Didático",
  "Persuasivo",
  "Descontraído",
  "Formal",
  "Proativo",
  "Consultivo",
];

const FERRAMENTAS_AGENDA = new Set<string>([
  "consultar_agenda",
  "criar_agendamento",
  "remarcar_agendamento",
  "cancelar_agendamento",
]);

const FERRAMENTAS = [
  {
    tipo: "palavra_comando",
    titulo: "Palavra comando",
    descricao: "Encerra a responsabilidade do agente e inicia um Fluxo quando o cliente envia exatamente a palavra-chave configurada.",
  },
  {
    tipo: "consultar_conhecimento",
    titulo: "Consultar conhecimento",
    descricao: "Busca trechos relevantes da base aprovada do agente.",
  },
  {
    tipo: "interpretar_arquivo",
    titulo: "Ler arquivos (PDF, Excel e Word)",
    descricao: "Analisa automaticamente documentos recebidos no WhatsApp. Extrai informações, calcula quando houver dados suficientes e segue instruções opcionais.",
  },
  {
    tipo: "enviar_material",
    titulo: "Enviar material",
    descricao: "Envia vídeos, imagens, áudios e documentos conforme a conversa, com materiais diretos ou vinculados aos conhecimentos.",
  },
  {
    tipo: "consultar_contato",
    titulo: "Consultar contato",
    descricao: "Lê somente os dados do contato da conversa atual.",
  },
  {
    tipo: "registrar_interesse_preferencia",
    titulo: "Registrar interesses e preferências",
    descricao: "Salva automaticamente uma observação curta em OBSERVAÇÕES CAPTURADAS do contato quando identificar uma nova preferência.",
  },
  { tipo:"consultar_cliente_integracao", titulo:"Consultar cliente", descricao:"Consulta o cadastro no CRM. Se uma integração externa for selecionada, consulta e sincroniza também os dados do sistema conectado." },
  { tipo:"solicitar_cobranca_integracao", titulo:"Solicitar cobrança", descricao:"Gera a segunda via automaticamente: vencida mais antiga ou, sem vencidas, a próxima futura em aberto. Permite selecionar contrato quando houver mais de um." },
  { tipo:"desbloqueio_confianca_integracao", titulo:"Desbloqueio de confiança", descricao:"Solicita a Promessa de Pagamento do SGP para o contrato escolhido pelo cliente." },
  {
    tipo: "consultar_produtos_estoque",
    titulo: "Consultar produtos e estoque",
    descricao: "Busca produtos cadastrados e informa disponibilidade e saldo atual, sem expor o preço.",
  },
  {
    tipo: "informar_valor_produto",
    titulo: "Informar valor do produto",
    descricao: "Consulta o preço de venda atual cadastrado antes de informar o cliente.",
  },
  {
    tipo: "consultar_servicos",
    titulo: "Consultar serviços",
    descricao: "Consulta serviços ativos, descrição, preço e duração cadastrados.",
  },
  {
    tipo: "gerar_cotacao_veicular",
    titulo: "Gerar cotação veicular",
    descricao: "Consulta a FIPE e gera somente os planos permitidos na configuração deste agente, conforme as regras comerciais da empresa.",
  },
  {
    tipo: "consultar_imoveis",
    titulo: "Consultar imóveis",
    descricao: "Busca somente imóveis disponíveis e responde com os dados cadastrados no módulo imobiliário.",
  },
  {
    tipo: "realizar_venda",
    titulo: "Realizar venda",
    descricao: "Cria um pedido de venda com o preço atual do cadastro e reserva o estoque disponível. Não confirma pagamento.",
  },
  {
    tipo: "consultar_agenda",
    titulo: "Consultar agenda",
    descricao: "Consulta disponibilidade na agenda ou grupo de distribuição configurado para este agente.",
  },
  {
    tipo: "criar_agendamento",
    titulo: "Criar agendamento",
    descricao: "Cria na agenda selecionada pela origem configurada após revalidar o horário e aplica o tipo de agendamento selecionado.",
  },
  {
    tipo: "remarcar_agendamento",
    titulo: "Remarcar agendamento",
    descricao: "Remarca compromissos da origem de agenda configurada com validação de conflito.",
  },
  {
    tipo: "cancelar_agendamento",
    titulo: "Cancelar agendamento",
    descricao: "Cancela compromissos da origem de agenda configurada de forma idempotente.",
  },
  {
    tipo: "transferir_humano",
    titulo: "Transferir para humano",
    descricao: "Permite que o agente transfira a conversa durante o atendimento.",
  },
] as const;

const CONDICOES_GATILHO: Array<{ valor: CondicaoGatilho; label: string }> = [
  { valor: "contem", label: "Contém" },
  { valor: "exata", label: "É exatamente" },
  { valor: "inicia_com", label: "Começa com" },
  { valor: "regex", label: "Expressão regular (regex)" },
];

const REGRAS_CONSUMO = {
  nome: {
    amarelo: 41,
    vermelho: 70,
    unidade: "caracteres",
    ideal: "Tamanho adequado. O nome é enviado em todas as chamadas da IA, mas neste tamanho o impacto no consumo é pequeno.",
    atencao: "O nome passou de 40 caracteres e pode aumentar o consumo recorrente de tokens durante o atendimento. Prefira uma identificação mais curta.",
    alto: "O nome está muito longo e adiciona texto desnecessário em todas as chamadas da IA. Reduza para uma identificação objetiva.",
  },
  caracteristicas: {
    amarelo: 81,
    vermelho: 140,
    unidade: "caracteres",
    ideal: "Tamanho adequado para definir o comportamento do agente sem aumentar demais o contexto.",
    atencao: "As características passaram de 80 caracteres e podem causar consumo maior de tokens durante o atendimento. Mantenha apenas as que realmente mudam a resposta.",
    alto: "As características estão muito longas e vão impactar em um grande consumo de tokens ao longo dos atendimentos. Remova termos repetidos ou pouco relevantes.",
  },
  prompt: {
    amarelo: 1401,
    vermelho: 2200,
    unidade: "caracteres",
    ideal: "Tamanho dentro da faixa recomendada para manter um agente completo sem aumentar demais o contexto fixo.",
    atencao: "O prompt passou de 1.400 caracteres e pode causar consumo maior de tokens durante o atendimento. Remova repetições e leve informações consultáveis para a base de conhecimento.",
    alto: "O prompt está muito longo e vai impactar em um grande consumo de tokens em cada atendimento. Resuma regras, elimine repetições e separe informações consultáveis na base de conhecimento.",
  },
  instrucoes: {
    amarelo: 851,
    vermelho: 1400,
    unidade: "caracteres",
    ideal: "Tamanho adequado para complementar o prompt com regras específicas sem aumentar demais o contexto.",
    atencao: "As instruções passaram de 850 caracteres e podem causar consumo maior de tokens durante o atendimento. Evite repetir regras que já estão no prompt principal.",
    alto: "As instruções estão muito longas e vão impactar em um grande consumo de tokens em cada atendimento. Mantenha somente exceções e regras realmente necessárias.",
  },
  contexto: {
    amarelo: 7,
    vermelho: 10,
    unidade: "mensagens",
    ideal: "Quantidade recomendada para manter boa continuidade da conversa com consumo controlado de tokens.",
    atencao: "O contexto passou de 6 mensagens e pode causar consumo maior de tokens durante o atendimento, porque mais histórico é reenviado em cada chamada.",
    alto: "O contexto está muito alto e vai impactar em um grande consumo de tokens durante o atendimento. Reduza a quantidade de mensagens recentes sempre que possível.",
  },
  conhecimentoTitulo: {
    amarelo: 41,
    vermelho: 70,
    unidade: "caracteres",
    ideal: "Tamanho adequado. Um título curto ajuda a busca e mantém o trecho consultado mais enxuto.",
    atencao: "O título passou de 40 caracteres e pode aumentar o contexto quando este conhecimento for consultado. Prefira um título direto.",
    alto: "O título está muito longo e adiciona texto desnecessário quando o conhecimento é enviado para a IA. Resuma o assunto em poucas palavras.",
  },
} satisfies Record<string, RegraConsumo>;

function nivelConsumo(valor: number, regra: RegraConsumo): NivelConsumo {
  if (valor > regra.vermelho) return "alto";
  if (valor >= regra.amarelo) return "atencao";
  return "ideal";
}

function estiloCampoConsumo(nivel: NivelConsumo) {
  if (nivel === "alto") {
    return {
      borderColor: "var(--crm-danger-strong)",
      background: "var(--crm-danger-bg)",
    };
  }
  if (nivel === "atencao") {
    return {
      borderColor: "var(--crm-warning-strong)",
      background: "var(--crm-warning-bg)",
    };
  }
  return undefined;
}

function OrientacaoConsumo({ valor, regra }: { valor: number; regra: RegraConsumo }) {
  const nivel = nivelConsumo(valor, regra);
  const mensagem = nivel === "alto" ? regra.alto : nivel === "atencao" ? regra.atencao : regra.ideal;
  const cor =
    nivel === "alto"
      ? "var(--crm-danger-text)"
      : nivel === "atencao"
        ? "var(--crm-warning-text)"
        : "var(--crm-text-muted)";
  return (
    <small className={styles.fieldHint} style={{ color: cor }}>
      <strong>{valor.toLocaleString("pt-BR")} {regra.unidade}</strong> - {mensagem}
    </small>
  );
}

function cloneAgente(agente: Agente): Agente {
  return JSON.parse(JSON.stringify(agente));
}

function normalizarAgente(
  agente: Agente,
  integracoes: OpcaoIntegracao[],
  nicho?: ContextoNichoFerramenta | null
) {
  const clone = cloneAgente(agente);
  clone.modo_atendimento =
    clone.modo_atendimento === "geral"
      ? "geral"
      : clone.modo_atendimento === "por_fluxo"
        ? "por_fluxo"
        : "economico";
  clone.integracoes_instagram_ids = Array.isArray(clone.integracoes_instagram_ids) ? clone.integracoes_instagram_ids : [];
  clone.atende_whatsapp = clone.atende_whatsapp !== false;
  clone.fluxos_ids = Array.isArray(clone.fluxos_ids) ? clone.fluxos_ids : [];
  clone.gatilhos = Array.isArray(clone.gatilhos) ? clone.gatilhos : [];
  clone.ferramentas = filtrarFerramentasPorNicho(clone.ferramentas || [], nicho);
  const metadata =
    clone.metadata_json && typeof clone.metadata_json === "object" && !Array.isArray(clone.metadata_json)
      ? clone.metadata_json
      : {};
  clone.metadata_json = {
    ...metadata,
    followup_inatividade: normalizarFollowupInatividade(metadata.followup_inatividade),
    encerramento_inatividade: normalizarEncerramentoInatividadeAgente(metadata.encerramento_inatividade),
    followup_janela_envio: normalizarJanelaEnvioFollowup(metadata.followup_janela_envio),
    followup_fallback_textos: Array.isArray(metadata.followup_fallback_textos)
      ? metadata.followup_fallback_textos : [],
    delay_dinamico: normalizarDelayDinamico(metadata.delay_dinamico),
    tamanho_mensagens: normalizarTamanhoMensagens(metadata.tamanho_mensagens),
  };
  clone.fallback_tipo = ["fluxo", "transferir_humano", "nenhum"].includes(
    clone.fallback_tipo
  )
    ? clone.fallback_tipo
    : "nenhum";
  clone.fallback_transferencia_json = {
    ...TRANSFERENCIA_PADRAO,
    ...(clone.fallback_transferencia_json || {}),
  };
  // Legado: nenhum ID significava todos os números. Usar IDs explícitos na tela.
  if (clone.atende_whatsapp && (!Array.isArray(clone.integracoes_whatsapp_ids) ||
      clone.integracoes_whatsapp_ids.length === 0)) {
    clone.integracoes_whatsapp_ids = integracoes.map((item) => item.id);
  }
  return clone;
}

function extrairCaracteristicas(valor?: string | null) {
  const vistos = new Set<string>();
  return String(valor || "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => {
      if (!item) return false;
      const chave = item.toLocaleLowerCase("pt-BR");
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    })
    .slice(0, LIMITE_CARACTERISTICAS);
}

export default function AgentesIaPage() {
  const [agentes, setAgentes] = useState<Agente[]>([]);
  const [selecionadoId, setSelecionadoId] = useState("");
  const [editor, setEditor] = useState<Agente | null>(null);
  const [nichoEmpresa, setNichoEmpresa] = useState<ContextoNichoFerramenta | null>(null);
  const [cotacaoConfigurada, setCotacaoConfigurada] = useState(false);
  const [cotacaoPendencias, setCotacaoPendencias] = useState<string[]>([]);
  const [integracoes, setIntegracoes] = useState<OpcaoIntegracao[]>([]);
  const [integracoesInstagram, setIntegracoesInstagram] = useState<OpcaoInstagram[]>([]);
  const [integracoesClientes, setIntegracoesClientes] = useState<OpcaoIntegracaoCliente[]>([]);
  const [fluxos, setFluxos] = useState<Opcao[]>([]);
  const [setores, setSetores] = useState<Opcao[]>([]);
  const [agendas, setAgendas] = useState<OpcaoAgenda[]>([]);
  const [gruposDistribuicao, setGruposDistribuicao] = useState<
    OpcaoGrupoDistribuicao[]
  >([]);
  const [atendentes, setAtendentes] = useState<OpcaoAtendente[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [duplicando, setDuplicando] = useState(false);
  const [alterandoStatus, setAlterandoStatus] = useState(false);
  const [apagando, setApagando] = useState(false);
  const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const [buscaCaracteristica, setBuscaCaracteristica] = useState("");
  const [seletorCaracteristicasAberto, setSeletorCaracteristicasAberto] = useState(false);
  const [novoConhecimento, setNovoConhecimento] = useState({
    titulo: "",
    categoria: "",
    conteudo: "",
    palavras_chave: "",
  });
  const [conhecimentoEditando, setConhecimentoEditando] = useState<Conhecimento | null>(null);
  const [conhecimentoParaExcluir, setConhecimentoParaExcluir] = useState<Conhecimento | null>(null);
  const [excluindoConhecimento, setExcluindoConhecimento] = useState(false);
  const [erroExclusaoConhecimento, setErroExclusaoConhecimento] = useState("");
  const [testeAberto, setTesteAberto] = useState(false);
  const [modalLeituraAberto, setModalLeituraAberto] = useState(false);
  const [modalMensagensTransferenciaAberto, setModalMensagensTransferenciaAberto] = useState(false);
  const [modalEstiloAgendamentoAberto, setModalEstiloAgendamentoAberto] = useState(false);

  useEffect(() => {
    if (!conhecimentoParaExcluir) return;
    const cancelarComEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !excluindoConhecimento) {
        setConhecimentoParaExcluir(null);
        setErroExclusaoConhecimento("");
      }
    };
    window.addEventListener("keydown", cancelarComEscape);
    return () => window.removeEventListener("keydown", cancelarComEscape);
  }, [conhecimentoParaExcluir, excluindoConhecimento]);

  const selecionado = useMemo(
    () => agentes.find((agente) => agente.id === selecionadoId) || null,
    [agentes, selecionadoId]
  );

  const ferramentasDisponiveis = useMemo(
    () => FERRAMENTAS.filter((item) => ferramentaPermitidaParaNicho(item.tipo, nichoEmpresa)),
    [nichoEmpresa]
  );

  const caracteristicasSelecionadas = useMemo(
    () => extrairCaracteristicas(editor?.tom_voz),
    [editor?.tom_voz]
  );

  const caracteristicasFiltradas = useMemo(() => {
    const busca = buscaCaracteristica.trim().toLocaleLowerCase("pt-BR");
    const selecionadas = new Set(
      caracteristicasSelecionadas.map((item) => item.toLocaleLowerCase("pt-BR"))
    );
    return CARACTERISTICAS_SUGERIDAS.filter((item) => {
      if (selecionadas.has(item.toLocaleLowerCase("pt-BR"))) return false;
      return !busca || item.toLocaleLowerCase("pt-BR").includes(busca);
    });
  }, [buscaCaracteristica, caracteristicasSelecionadas]);

  const podeAdicionarPersonalizada = useMemo(() => {
    const busca = buscaCaracteristica.trim();
    if (!busca || caracteristicasSelecionadas.length >= LIMITE_CARACTERISTICAS) return false;
    const chave = busca.toLocaleLowerCase("pt-BR");
    return ![...CARACTERISTICAS_SUGERIDAS, ...caracteristicasSelecionadas].some(
      (item) => item.toLocaleLowerCase("pt-BR") === chave
    );
  }, [buscaCaracteristica, caracteristicasSelecionadas]);

  const usaFerramentasAgenda = useMemo(
    () =>
      editor?.ferramentas?.some(
        (item) => item.ativo && FERRAMENTAS_AGENDA.has(item.tipo)
      ) || false,
    [editor?.ferramentas]
  );

  const origemAgendaConfigurada = useMemo(() => {
    for (const item of editor?.ferramentas || []) {
      if (!FERRAMENTAS_AGENDA.has(item.tipo)) continue;
      const grupoId = String(
        item.config_json?.grupo_distribuicao_id || "",
      ).trim();
      if (grupoId) return { tipo: "grupo" as const, id: grupoId };
      const agendaId = String(item.config_json?.agenda_id || "").trim();
      if (agendaId) return { tipo: "agenda" as const, id: agendaId };
    }
    return null;
  }, [editor?.ferramentas]);

  const origemAgendaConfiguradaValor = origemAgendaConfigurada
    ? `${origemAgendaConfigurada.tipo}:${origemAgendaConfigurada.id}`
    : "";
  const configCriarAgendamento = configFerramenta("criar_agendamento");
  const modoExecucaoAgendamento = normalizarModoExecucaoAgendamento(
    configCriarAgendamento.modo_execucao,
  );

  const transferencia = useMemo(
    () => ({ ...TRANSFERENCIA_PADRAO, ...(editor?.fallback_transferencia_json || {}) }),
    [editor?.fallback_transferencia_json]
  );

  const followupInatividade = useMemo(
    () => normalizarFollowupInatividade(editor?.metadata_json?.followup_inatividade),
    [editor?.metadata_json]
  );
  const encerramentoInatividade = useMemo(
    () => normalizarEncerramentoInatividadeAgente(editor?.metadata_json?.encerramento_inatividade),
    [editor?.metadata_json]
  );

  const janelaFollowup = normalizarJanelaEnvioFollowup(editor?.metadata_json?.followup_janela_envio);
  const fallbackTextosFollowup = Array.isArray(editor?.metadata_json?.followup_fallback_textos)
    ? editor.metadata_json.followup_fallback_textos as string[] : [];
  const configTransferir = editor?.ferramentas?.find((item) => item.tipo === "transferir_humano")?.config_json || {};
  const mensagensTransferencia = {
    antes: String(configTransferir.mensagem_pre_transferencia ?? transferencia.mensagem_pre_transferencia ?? ""),
    depois: String(configTransferir.mensagem_pos_transferencia ?? transferencia.mensagem_pos_transferencia ?? ""),
  };
  const delayDinamico = normalizarDelayDinamico(editor?.metadata_json?.delay_dinamico);

  const todosFluxosEconomico = (editor?.fluxos_ids || []).length === 0;
  const gatilhosValidos = (editor?.gatilhos || []).filter((item) => item.valor.trim());

  async function carregar(preferirId?: string) {
    setCarregando(true);
    setErro("");
    try {
      const [res, resNicho] = await Promise.all([
        fetch("/api/agentes-ia", { cache: "no-store" }),
        fetch("/api/agentes-ia/nicho", { cache: "no-store" }),
      ]);
      const [json, jsonNicho] = (await Promise.all([
        res.json(),
        resNicho.json(),
      ])) as [RespostaLista, RespostaNicho];
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao carregar agentes.");
      if (!resNicho.ok || !jsonNicho.ok) {
        throw new Error(jsonNicho.error || "Erro ao carregar o nicho da empresa.");
      }
      const nichoAtual = jsonNicho.nicho || null;
      const opcoesIntegracoes = json.opcoes?.integracoes || [];
      const agentesNormalizados = (json.agentes || []).map((agente) =>
        normalizarAgente(agente, opcoesIntegracoes, nichoAtual)
      );
      setNichoEmpresa(nichoAtual);
      setCotacaoConfigurada(Boolean(json.cotacao_configuracao?.pronta));
      setCotacaoPendencias(json.cotacao_configuracao?.pendencias||[]);
      setAgentes(agentesNormalizados);
      setIntegracoes(opcoesIntegracoes);
      setIntegracoesInstagram(json.opcoes?.integracoes_instagram || []);
      setIntegracoesClientes(json.opcoes?.integracoes_clientes || []);
      setFluxos(json.opcoes?.fluxos || []);
      setSetores(json.opcoes?.setores || []);
      setAgendas(json.opcoes?.agendas || []);
      setGruposDistribuicao(json.opcoes?.grupos_distribuicao || []);
      setAtendentes(json.opcoes?.atendentes || []);
      const proximoId =
        (preferirId && agentesNormalizados.some((item) => item.id === preferirId) && preferirId) ||
        (selecionadoId && agentesNormalizados.some((item) => item.id === selecionadoId) && selecionadoId) ||
        agentesNormalizados[0]?.id ||
        "";
      setSelecionadoId(proximoId);
      const proximo = agentesNormalizados.find((item) => item.id === proximoId) || null;
      setEditor(proximo ? cloneAgente(proximo) : null);
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao carregar agentes.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => {
    void carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selecionado) {
      setEditor(normalizarAgente(selecionado, integracoes, nichoEmpresa));
      setConhecimentoEditando(null);
      setTesteAberto(false);
      setModalMensagensTransferenciaAberto(false);
      setBuscaCaracteristica("");
      setSeletorCaracteristicasAberto(false);
    }
  }, [selecionado, integracoes, nichoEmpresa]);

  async function criarAgente() {
    setErro("");
    setSucesso("");
    try {
      const res = await fetch("/api/agentes-ia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nome: `Agente ${agentes.length + 1}` }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao criar agente.");
      await carregar(json.agente.id);
      setSucesso("Agente criado pausado. Configure o modo, o roteamento e a contingência antes de ativar.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao criar agente.");
    }
  }

  async function duplicarAgente() {
    if (!editor || duplicando) return;

    setDuplicando(true);
    setErro("");
    setSucesso("");

    try {
      const res = await fetch("/api/agentes-ia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duplicar_id: editor.id }),
      });
      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao duplicar agente.");
      }

      await carregar(json.agente.id);
      setSucesso(
        `Agente “${json.agente.nome}” duplicado como rascunho. Revise a configuração antes de ativar.`
      );
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao duplicar agente.");
    } finally {
      setDuplicando(false);
    }
  }

  function ferramentaAtiva(tipo: string) {
    return editor?.ferramentas?.some((item) => item.tipo === tipo && item.ativo) || false;
  }

  function configFerramenta(tipo: string) {
    return editor?.ferramentas?.find((item) => item.tipo === tipo)?.config_json || {};
  }

  function alternarFerramenta(tipo: string) {
    if (!editor || !ferramentaPermitidaParaNicho(tipo, nichoEmpresa)) return;
    const existe = editor.ferramentas.find((item) => item.tipo === tipo);
    const ativando = !existe || !existe.ativo;
    const configAgenda =
      ativando && FERRAMENTAS_AGENDA.has(tipo) && origemAgendaConfigurada
        ? {
            agenda_id:
              origemAgendaConfigurada.tipo === "agenda"
                ? origemAgendaConfigurada.id
                : null,
            grupo_distribuicao_id:
              origemAgendaConfigurada.tipo === "grupo"
                ? origemAgendaConfigurada.id
                : null,
          }
        : {};
    const proxima = existe
      ? editor.ferramentas.map((item) =>
          item.tipo === tipo
            ? {
                ...item,
                ativo: !item.ativo,
                config_json: { ...(item.config_json || {}), ...configAgenda },
              }
            : item
        )
      : [...editor.ferramentas, { tipo, ativo: true, config_json: configAgenda }];
    setEditor({ ...editor, ferramentas: proxima });
  }

  function atualizarConfigFerramenta(tipo: string, chave: string, valor: unknown) {
    if (!ferramentaPermitidaParaNicho(tipo, nichoEmpresa)) return;
    setEditor((atual) => {
      if (!atual) return atual;
      const existe = atual.ferramentas.find((item) => item.tipo === tipo);
      const proxima = existe
        ? atual.ferramentas.map((item) =>
            item.tipo === tipo
              ? { ...item, config_json: { ...(item.config_json || {}), [chave]: valor } }
              : item
          )
        : [...atual.ferramentas, { tipo, ativo: true, config_json: { [chave]: valor } }];
      return { ...atual, ferramentas: proxima };
    });
  }

  function atualizarMensagensTransferencia(
    chave: "mensagem_pre_transferencia" | "mensagem_pos_transferencia", valor: string,
  ) {
    setEditor((atual) => {
      if (!atual) return atual;
      return {
        ...atual,
        fallback_transferencia_json: {
          ...TRANSFERENCIA_PADRAO, ...(atual.fallback_transferencia_json || {}), [chave]: valor,
        },
        ferramentas: atual.ferramentas.map((item) =>
          item.tipo === "transferir_humano"
            ? { ...item, config_json: { ...(item.config_json || {}), [chave]: valor } }
            : item
        ),
      };
    });
  }

  function atualizarJanelaFollowup(chave: "ativo" | "inicio" | "fim" | "timezone", valor: string | boolean) {
    setEditor((atual) => {
      if (!atual) return atual;
      const anterior=normalizarJanelaEnvioFollowup(atual.metadata_json?.followup_janela_envio);
      return {...atual,metadata_json:{...(atual.metadata_json||{}),
        followup_janela_envio:{...anterior,modo:"bloquear",[chave]:valor}}};
    });
  }

  function atualizarFallbackFollowup(indice: number, valor: string) {
    setEditor((atual) => {
      if (!atual) return atual;
      const anteriores = Array.isArray(atual.metadata_json?.followup_fallback_textos)
        ? [...atual.metadata_json.followup_fallback_textos] as string[] : [];
      anteriores[indice] = valor;
      return {
        ...atual,
        metadata_json: { ...(atual.metadata_json || {}), followup_fallback_textos: anteriores },
      };
    });
  }

  function atualizarOrigemAgendaFerramentas(valor: string) {
    if (!editor) return;
    const [tipoOrigem, idOrigem] = valor.split(":");
    const agendaId = tipoOrigem === "agenda" && idOrigem ? idOrigem : null;
    const grupoDistribuicaoId =
      tipoOrigem === "grupo" && idOrigem ? idOrigem : null;
    const proxima = editor.ferramentas.map((item) =>
      FERRAMENTAS_AGENDA.has(item.tipo)
        ? {
            ...item,
            config_json: {
              ...(item.config_json || {}),
              agenda_id: agendaId,
              grupo_distribuicao_id: grupoDistribuicaoId,
            },
          }
        : item,
    );
    setEditor({ ...editor, ferramentas: proxima });
  }

  function alternarInstagram(id: string) {
    if (!editor) return;
    const atuais = editor.integracoes_instagram_ids || [];
    setEditor({...editor,integracoes_instagram_ids:atuais.includes(id) ? atuais.filter(x=>x!==id) : [...atuais,id]});
  }

  function alternarIntegracao(id: string) {
    if (!editor) return;
    const atuais = editor.atende_whatsapp !== false ? editor.integracoes_whatsapp_ids || [] : [];
    const proximos = atuais.includes(id) ? atuais.filter((item) => item !== id) : [...atuais, id];
    setEditor({ ...editor, atende_whatsapp: proximos.length > 0, integracoes_whatsapp_ids: proximos });
  }

  function selecionarTodasIntegracoes() {
    if (!editor) return;
    setEditor({
      ...editor, atende_whatsapp: integracoes.length > 0,
      integracoes_whatsapp_ids: integracoes.map((item) => item.id),
      integracoes_instagram_ids: integracoesInstagram.map((item) => item.id),
    });
  }

  function alterarModo(modo: ModoAtendimento) {
    if (!editor) return;
    setEditor({
      ...editor,
      modo_atendimento: modo,
      fallback_exclusivo: modo === "geral" ? editor.fallback_exclusivo : false,
      fluxos_ids: modo === "por_fluxo" ? [] : editor.fluxos_ids,
      gatilhos: modo === "por_fluxo" ? [] : editor.gatilhos,
    });
  }

  function alternarFluxo(id: string) {
    if (!editor) return;
    const atuais = editor.fluxos_ids || [];
    if (atuais.length === 0) {
      setEditor({ ...editor, fluxos_ids: [id] });
      return;
    }
    const proximos = atuais.includes(id)
      ? atuais.filter((item) => item !== id)
      : [...atuais, id];
    setEditor({ ...editor, fluxos_ids: proximos });
  }

  function adicionarGatilho() {
    if (!editor) return;
    setEditor({
      ...editor,
      gatilhos: [
        ...(editor.gatilhos || []),
        { tipo_gatilho: "palavra_chave", valor: "", condicao: "contem", ativo: true },
      ],
    });
  }

  function atualizarGatilho(indice: number, patch: Partial<GatilhoAgente>) {
    if (!editor) return;
    const gatilhos = (editor.gatilhos || []).map((item, atual) =>
      atual === indice ? { ...item, ...patch } : item
    );
    setEditor({ ...editor, gatilhos });
  }

  function removerGatilho(indice: number) {
    if (!editor) return;
    setEditor({
      ...editor,
      gatilhos: (editor.gatilhos || []).filter((_, atual) => atual !== indice),
    });
  }

  function alterarFallbackTipo(tipo: FallbackTipo) {
    if (!editor) return;
    setEditor({
      ...editor,
      fallback_tipo: tipo,
      fallback_fluxo_id: tipo === "fluxo" ? editor.fallback_fluxo_id : null,
      fallback_sem_contingencia_aceito:
        tipo === "nenhum" ? false : editor.fallback_sem_contingencia_aceito,
      fallback_transferencia_json: {
        ...TRANSFERENCIA_PADRAO,
        ...(editor.fallback_transferencia_json || {}),
      },
    });
  }

  function atualizarTransferencia(patch: Partial<TransferenciaFallback>) {
    if (!editor) return;
    const proxima = { ...transferencia, ...patch };
    if (patch.escopo_fila === "geral") {
      proxima.setor_id = null;
      proxima.atendente_id = null;
      proxima.estrategia_transferencia = "fila_setor";
      proxima.incluir_administradores_distribuicao = false;
    }
    if (patch.estrategia_transferencia && patch.estrategia_transferencia !== "atendente_especifico") {
      proxima.atendente_id = null;
    }
    setEditor({ ...editor, fallback_transferencia_json: proxima });
  }

  function adicionarCaracteristica(valor: string) {
    if (!editor) return;
    const item = valor.trim().replace(/\s+/g, " ").slice(0, 40);
    if (!item) return;
    const atuais = extrairCaracteristicas(editor.tom_voz);
    if (atuais.length >= LIMITE_CARACTERISTICAS) return;
    if (
      atuais.some(
        (atual) => atual.toLocaleLowerCase("pt-BR") === item.toLocaleLowerCase("pt-BR")
      )
    ) {
      setBuscaCaracteristica("");
      return;
    }
    setEditor({ ...editor, tom_voz: [...atuais, item].join(", ") });
    setBuscaCaracteristica("");
    setSeletorCaracteristicasAberto(true);
  }

  function removerCaracteristica(valor: string) {
    if (!editor) return;
    const proximas = extrairCaracteristicas(editor.tom_voz).filter((item) => item !== valor);
    setEditor({ ...editor, tom_voz: proximas.join(", ") || null });
  }

  function validarAntesDeAtivar() {
    if (!editor) return false;
    if (usaFerramentasAgenda && !origemAgendaConfigurada) {
      setErro("Selecione e salve uma agenda ou grupo de distribuição antes de ativar o agente.");
      return false;
    }
    if (
      editor.modo_atendimento === "geral" &&
      !editor.fallback_exclusivo &&
      gatilhosValidos.length === 0
    ) {
      setErro("No modo Geral, adicione pelo menos uma palavra-chave ou marque o agente como fallback exclusivo.");
      return false;
    }
    if (editor.fallback_tipo === "fluxo" && !editor.fallback_fluxo_id) {
      setErro("Selecione o fluxo que assumirá quando a IA estiver indisponível.");
      return false;
    }
    if (
      editor.fallback_tipo === "transferir_humano" &&
      transferencia.escopo_fila === "setor" &&
      !transferencia.setor_id
    ) {
      setErro("Selecione o setor da transferência de contingência.");
      return false;
    }
    if (
      editor.fallback_tipo === "transferir_humano" &&
      transferencia.estrategia_transferencia === "atendente_especifico" &&
      !transferencia.atendente_id
    ) {
      setErro("Selecione o atendente específico da contingência.");
      return false;
    }
    if (editor.fallback_tipo === "nenhum" && !editor.fallback_sem_contingencia_aceito) {
      setErro("Confirme o aviso de responsabilidade para ativar o agente sem contingência.");
      return false;
    }
    return true;
  }

  async function salvar() {
    if (!editor) return;
    const erroFollowup = erroValidacaoFollowupInatividade(followupInatividade);
    if (erroFollowup) {
      setErro(erroFollowup);
      setSucesso("");
      return;
    }
    if (usaFerramentasAgenda && !origemAgendaConfigurada) {
      setErro("Selecione uma agenda ou grupo de distribuição antes de salvar as ferramentas de agenda.");
      setSucesso("");
      return;
    }
    setSalvando(true);
    setErro("");
    setSucesso("");
    try {
      const integracoesSelecionadas = editor.atende_whatsapp !== false
        ? (editor.integracoes_whatsapp_ids || []) : [];
      if (!integracoesSelecionadas.length && !(editor.integracoes_instagram_ids || []).length) {
        setErro("Selecione pelo menos um número do WhatsApp ou uma conta Instagram.");
        setSalvando(false);
        return;
      }

      const resHorario = await fetch("/api/agentes-ia/horario", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editor.id, horarios: editor.horarios }),
      });
      const jsonHorario = await resHorario.json();
      if (!resHorario.ok || !jsonHorario.ok) {
        throw new Error(jsonHorario.error || "Erro ao salvar horário de atendimento.");
      }

      const res = await fetch("/api/agentes-ia", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editor.id,
          acao: "salvar",
          nome: editor.nome,
          descricao: editor.descricao,
          prompt_sistema: editor.prompt_sistema,
          tom_voz: editor.tom_voz,
          instrucoes: editor.instrucoes,
          max_mensagens_contexto: editor.max_mensagens_contexto,
          debounce_ms: editor.debounce_ms,
          tamanho_mensagens: normalizarTamanhoMensagens(editor.metadata_json?.tamanho_mensagens),
          delay_dinamico: delayDinamico,
          followup_inatividade: followupInatividade,
          encerramento_inatividade: encerramentoInatividade,
          followup_janela_envio: janelaFollowup,
          followup_fallback_textos: fallbackTextosFollowup,
          modo_atendimento: editor.modo_atendimento,
          fluxos_ids: editor.fluxos_ids || [],
          fallback_exclusivo: editor.fallback_exclusivo === true,
          gatilhos: editor.gatilhos || [],
          fallback_tipo: editor.fallback_tipo,
          fallback_fluxo_id: editor.fallback_fluxo_id,
          fallback_transferencia_json: transferencia,
          fallback_sem_contingencia_aceito:
            editor.fallback_sem_contingencia_aceito === true,
          integracoes_whatsapp_ids: integracoesSelecionadas,
          integracoes_instagram_ids: editor.integracoes_instagram_ids || [],
          atende_whatsapp: editor.atende_whatsapp !== false,
          ferramentas: filtrarFerramentasPorNicho(editor.ferramentas, nichoEmpresa),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao salvar agente.");
      const agentesNormalizados = (json.agentes || []).map((agente: Agente) =>
        normalizarAgente(agente, integracoes, nichoEmpresa)
      );
      setAgentes(agentesNormalizados);
      const atualizado = agentesNormalizados.find((item: Agente) => item.id === editor.id);
      if (atualizado) setEditor(cloneAgente(atualizado));
      setSucesso("Configuração salva.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao salvar agente.");
    } finally {
      setSalvando(false);
    }
  }

  async function alterarEstado(acao: "ativar" | "pausar") {
    if (!editor) return;
    if (acao === "ativar" && !validarAntesDeAtivar()) return;
    setAlterandoStatus(true);
    setErro("");
    setSucesso("");
    try {
      const res = await fetch("/api/agentes-ia", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editor.id, acao }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(
          json.error || (acao === "ativar" ? "Erro ao ativar agente." : "Erro ao pausar agente.")
        );
      }
      const agentesNormalizados = (json.agentes || []).map((agente: Agente) =>
        normalizarAgente(agente, integracoes, nichoEmpresa)
      );
      setAgentes(agentesNormalizados);
      const atualizado = agentesNormalizados.find((item: Agente) => item.id === editor.id);
      if (atualizado) setEditor(cloneAgente(atualizado));
      setSucesso(acao === "ativar" ? "Agente ativado." : "Agente pausado.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao alterar estado do agente.");
    } finally {
      setAlterandoStatus(false);
    }
  }

  async function apagarDefinitivamente() {
    if (!editor || editor.status === "ativo") return;
    setApagando(true);
    setErro("");
    setSucesso("");
    try {
      const res = await fetch(`/api/agentes-ia?id=${encodeURIComponent(editor.id)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao apagar agente.");
      setConfirmandoExclusao(false);
      setSelecionadoId("");
      await carregar();
      setSucesso("Agente apagado definitivamente.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao apagar agente.");
    } finally {
      setApagando(false);
    }
  }

  async function adicionarConhecimento() {
    if (!editor || !novoConhecimento.titulo.trim() || !novoConhecimento.conteudo.trim()) return;
    setErro("");
    try {
      const res = await fetch("/api/agentes-ia", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editor.id,
          acao: "adicionar_conhecimento",
          ...novoConhecimento,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao adicionar conhecimento.");
      const agentesNormalizados = (json.agentes || []).map((agente: Agente) =>
        normalizarAgente(agente, integracoes, nichoEmpresa)
      );
      setAgentes(agentesNormalizados);
      const atualizado = agentesNormalizados.find((item: Agente) => item.id === editor.id);
      if (atualizado) setEditor(cloneAgente(atualizado));
      setNovoConhecimento({ titulo: "", categoria: "", conteudo: "", palavras_chave: "" });
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao adicionar conhecimento.");
    }
  }

  function solicitarExclusaoConhecimento(conhecimento: Conhecimento) {
    setConhecimentoParaExcluir(conhecimento);
    setErroExclusaoConhecimento("");
  }

  function cancelarExclusaoConhecimento() {
    if (excluindoConhecimento) return;
    setConhecimentoParaExcluir(null);
    setErroExclusaoConhecimento("");
  }

  async function excluirConhecimentoConfirmado() {
    if (!editor || !conhecimentoParaExcluir || excluindoConhecimento) return;
    const agenteId = editor.id;
    const conhecimentoId = conhecimentoParaExcluir.id;
    if (!(editor.conhecimentos || []).some((item) => item.id === conhecimentoId)) {
      setErroExclusaoConhecimento("Este conhecimento não está mais vinculado ao agente selecionado.");
      return;
    }
    setExcluindoConhecimento(true);
    setErroExclusaoConhecimento("");
    setErro("");
    try {
      const res = await fetch("/api/agentes-ia", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: agenteId,
          acao: "excluir_conhecimento",
          conhecimento_id: conhecimentoId,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Erro ao excluir conhecimento.");
      const agentesNormalizados = (json.agentes || []).map((agente: Agente) =>
        normalizarAgente(agente, integracoes, nichoEmpresa)
      );
      setAgentes(agentesNormalizados);
      const atualizado = agentesNormalizados.find((item: Agente) => item.id === agenteId);
      if (atualizado) setEditor(cloneAgente(atualizado));
      setConhecimentoParaExcluir(null);
      setSucesso("Conhecimento excluído.");
    } catch (error) {
      setErroExclusaoConhecimento(error instanceof Error ? error.message : "Erro ao excluir conhecimento.");
    } finally {
      setExcluindoConhecimento(false);
    }
  }

  function aplicarConhecimentoAtualizado(conhecimento: Conhecimento) {
    if (!editor) return;
    const agenteId = editor.id;
    const atualizarLista = (itens: Conhecimento[]) =>
      itens.map((item) => (item.id === conhecimento.id ? conhecimento : item));

    setEditor({
      ...editor,
      conhecimentos: atualizarLista(editor.conhecimentos || []),
    });
    setAgentes((atuais) =>
      atuais.map((agente) =>
        agente.id === agenteId
          ? { ...agente, conhecimentos: atualizarLista(agente.conhecimentos || []) }
          : agente
      )
    );
    setConhecimentoEditando(null);
    setErro("");
    setSucesso("Conhecimento atualizado.");
  }

  if (carregando) {
    return (
      <div className={styles.loadingPage}>
        <Loader2 size={24} className={styles.spin} />
        <span>Carregando agentes...</span>
      </div>
    );
  }

  return (
    <>
      <main className={styles.page}>
        <header className={styles.header}>
          <div>
            <span className={styles.eyebrow}>
              <Sparkles size={15} /> Automação inteligente
            </span>
            <h1>Agentes de IA</h1>
            <p>
              Escolha quando a IA entra no atendimento, como cada agente é roteado e o que acontece caso a IA fique indisponível.
            </p>
          </div>
          <button type="button" className={styles.primaryButton} onClick={criarAgente}>
            <Plus size={18} /> Novo agente
          </button>
        </header>

        {(erro || sucesso) && (
          <div className={`${styles.notice} ${erro ? styles.noticeError : styles.noticeSuccess}`}>
            {erro || sucesso}
          </div>
        )}

        <div className={styles.workspace}>
          <aside className={styles.agentList}>
            <div className={styles.listHeader}>
              <strong>Seus agentes</strong>
              <span>{agentes.length}</span>
            </div>
            {agentes.length === 0 ? (
              <div className={styles.emptyList}>
                <Bot size={30} />
                <div>
                  <strong>Nenhum agente criado</strong>
                  <p>Crie seu primeiro agente para começar.</p>
                </div>
              </div>
            ) : (
              agentes.map((agente) => {
                const ativo = agente.status === "ativo";
                const rascunho = agente.status === "rascunho";
                return (
                  <button
                    key={agente.id}
                    type="button"
                    className={`${styles.agentCard} ${
                      agente.id === selecionadoId ? styles.agentCardActive : ""
                    }`}
                    onClick={() => setSelecionadoId(agente.id)}
                  >
                    <span className={styles.agentIcon}>
                      <Bot size={19} />
                    </span>
                    <span className={styles.agentCardText}>
                      <strong>{agente.nome}</strong>
                      <small>
                        {agente.modo_atendimento === "economico"
                          ? "Econômico"
                          : agente.modo_atendimento === "por_fluxo"
                            ? "Por fluxo"
                            : "Geral"} · {ativo ? "Ativo" : rascunho ? "Rascunho" : "Pausado"}
                      </small>
                    </span>
                    <span
                      className={`${styles.statusDot} ${
                        ativo
                          ? styles.status_ativo
                          : rascunho
                            ? styles.status_rascunho
                            : styles.status_inativo
                      }`}
                    />
                  </button>
                );
              })
            )}
          </aside>

          <section className={styles.editorArea}>
            {!editor ? (
              <div className={styles.emptyEditor}>
                <Bot size={42} />
                <h2>Crie seu primeiro agente</h2>
                <p>Todo novo agente começa pausado e só atende depois de ser ativado.</p>
              </div>
            ) : (
              <>
                <div className={styles.editorTopbar}>
                  <div>
                    <span
                      className={`${styles.badge} ${
                        editor.status === "ativo"
                          ? styles.badgeActive
                          : editor.status === "rascunho"
                            ? styles.badgeDraft
                            : styles.badgePaused
                      }`}
                    >
                      <Zap size={13} />{" "}
                      {editor.status === "ativo"
                        ? "Ativo"
                        : editor.status === "rascunho"
                          ? "Rascunho"
                          : "Pausado"}
                    </span>
                    <h2>{editor.nome}</h2>
                  </div>
                  <div className={styles.topActions}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={salvar}
                      disabled={salvando || alterandoStatus}
                    >
                      {salvando ? <Loader2 size={17} className={styles.spin} /> : <Save size={17} />}
                      Salvar
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={duplicarAgente}
                      disabled={duplicando || salvando || alterandoStatus}
                    >
                      {duplicando ? (
                        <Loader2 size={17} className={styles.spin} />
                      ) : (
                        <Copy size={17} />
                      )}
                      {duplicando ? "Duplicando..." : "Duplicar"}
                    </button>
                    <span className={styles.actionDivider} aria-hidden="true" />
                    {editor.status === "ativo" ? (
                      <button
                        type="button"
                        className={styles.pauseButton}
                        onClick={() => alterarEstado("pausar")}
                        disabled={alterandoStatus}
                      >
                        {alterandoStatus ? (
                          <Loader2 size={17} className={styles.spin} />
                        ) : (
                          <Pause size={17} />
                        )}
                        Pausar
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={styles.dangerGhost}
                          onClick={() => setConfirmandoExclusao(true)}
                          disabled={alterandoStatus}
                        >
                          <Trash2 size={16} /> Apagar
                        </button>
                        <button
                          type="button"
                          className={styles.activateButton}
                          onClick={() => alterarEstado("ativar")}
                          disabled={alterandoStatus}
                        >
                          {alterandoStatus ? (
                            <Loader2 size={17} className={styles.spin} />
                          ) : (
                            <Play size={17} />
                          )}
                          Ativar
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <section className={styles.panel}>
                  <div className={styles.panelTitle}>
                    <Sparkles size={18} />
                    <div>
                      <h3>Modo de atendimento</h3>
                      <p>
                        O custo de tokens por resposta da IA é o mesmo nos dois modos. O que muda é quantas vezes a IA precisa entrar no atendimento.
                      </p>
                    </div>
                  </div>
                  <div className={styles.gridTwo}>
                    <label
                      className={`${styles.toolCard} ${
                        editor.modo_atendimento === "economico" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="modo_agente"
                        checked={editor.modo_atendimento === "economico"}
                        onChange={() => alterarModo("economico")}
                      />
                      <strong>Econômico</strong>
                      <p>
                        O Fluxo faz o primeiro atendimento e não usa este agente enquanto a conversa segue o caminho esperado. A IA entra quando o cliente responde algo inválido ou fora do que o Fluxo consegue tratar.
                      </p>
                      <p>
                        <b>Exemplo:</b> o Fluxo pergunta “Sim ou Não”; o cliente responde “depende do valor”. O agente assume a partir daí.
                      </p>
                      <p>
                        <b>Por que economiza:</b> cada resposta da IA custa igual ao modo Geral, mas a IA é chamada menos vezes.
                      </p>
                    </label>

                    <label
                      className={`${styles.toolCard} ${
                        editor.modo_atendimento === "geral" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="modo_agente"
                        checked={editor.modo_atendimento === "geral"}
                        onChange={() => alterarModo("geral")}
                      />
                      <strong>Geral</strong>
                      <p>
                        A IA atende desde a abertura da conversa, antes de um Fluxo ser iniciado. Ela pode ser acionada por palavras-chave ou funcionar como o fallback exclusivo do WhatsApp.
                      </p>
                      <p>
                        <b>Exemplo:</b> “quero orçamento” chama o agente configurado para essa palavra. Sem palavra-chave, o agente fallback exclusivo assume.
                      </p>
                      <p>
                        <b>Consumo:</b> tende a gastar mais tokens no total porque participa de mais atendimentos.
                      </p>
                    </label>

                    <label
                      className={`${styles.toolCard} ${
                        editor.modo_atendimento === "por_fluxo" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="modo_agente"
                        checked={editor.modo_atendimento === "por_fluxo"}
                        onChange={() => alterarModo("por_fluxo")}
                      />
                      <strong>Por fluxo</strong>
                      <p>
                        Este agente não atende novas conversas e não funciona como fallback. Ele só assume quando um bloco Transferir do Fluxo o seleciona explicitamente.
                      </p>
                      <p>
                        <b>Exemplo:</b> a opção “Quero contratar” transfere a conversa para o agente Comercial, que passa a ser o responsável até encerrar ou transferir o atendimento.
                      </p>
                      <p>
                        <b>Vantagem:</b> permite vários agentes especializados no mesmo número sem conflito com o agente Econômico.
                      </p>
                    </label>
                  </div>
                </section>

                <div className={styles.gridTwo}>
                  <section className={styles.panel}>
                    <div className={styles.panelTitle}>
                      <Bot size={18} />
                      <div>
                        <h3>Identidade e comportamento</h3>
                        <p>Defina quem é o agente e como ele deve se comunicar.</p>
                      </div>
                    </div>
                    <div className={styles.scopeHint}>
                      <strong>Referência real de consumo:</strong> as chamadas mais econômicas do agente Especialista CRM Prosperity ficaram em aproximadamente 946–980 tokens de entrada, usando 4 mensagens de contexto. O perfil enxuto de referência usa cerca de 1.356 caracteres de prompt, 812 de instruções e 56 de características. As faixas abaixo são orientativas e não bloqueiam a configuração.
                    </div>
                    <div className={styles.formGrid}>
                      <label className={styles.field}>
                        <span>Nome</span>
                        <input
                          value={editor.nome}
                          style={estiloCampoConsumo(
                            nivelConsumo(editor.nome.length, REGRAS_CONSUMO.nome)
                          )}
                          onChange={(event) => setEditor({ ...editor, nome: event.target.value })}
                        />
                        <OrientacaoConsumo valor={editor.nome.length} regra={REGRAS_CONSUMO.nome} />
                      </label>
                      <label className={styles.field}>
                        <span>Descrição interna</span>
                        <input
                          value={editor.descricao || ""}
                          onChange={(event) =>
                            setEditor({ ...editor, descricao: event.target.value })
                          }
                          placeholder="Ex.: Especialista em orçamento e vendas"
                        />
                        <small className={styles.fieldHint}>
                          Uso interno. Este texto não é enviado ao modelo e não aumenta o contexto do atendimento.
                        </small>
                      </label>
                    </div>

                    <div className={`${styles.field} ${styles.characteristicsField}`}>
                      <div className={styles.fieldHeading}>
                        <span>Características da resposta</span>
                        <small>
                          {caracteristicasSelecionadas.length}/{LIMITE_CARACTERISTICAS}
                        </small>
                      </div>
                      <div
                        className={styles.characteristicsBox}
                        style={estiloCampoConsumo(
                          nivelConsumo(
                            String(editor.tom_voz || "").length,
                            REGRAS_CONSUMO.caracteristicas
                          )
                        )}
                      >
                        {caracteristicasSelecionadas.length > 0 && (
                          <div className={styles.characteristicChips}>
                            {caracteristicasSelecionadas.map((item) => (
                              <span key={item} className={styles.characteristicChip}>
                                {item}
                                <button
                                  type="button"
                                  onClick={() => removerCaracteristica(item)}
                                  title={`Remover ${item}`}
                                >
                                  <X size={13} />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className={styles.characteristicSearch}>
                          <Search size={16} />
                          <input
                            value={buscaCaracteristica}
                            disabled={caracteristicasSelecionadas.length >= LIMITE_CARACTERISTICAS}
                            onFocus={() => setSeletorCaracteristicasAberto(true)}
                            onBlur={() =>
                              window.setTimeout(() => setSeletorCaracteristicasAberto(false), 120)
                            }
                            onChange={(event) => {
                              setBuscaCaracteristica(event.target.value);
                              setSeletorCaracteristicasAberto(true);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && buscaCaracteristica.trim()) {
                                event.preventDefault();
                                adicionarCaracteristica(buscaCaracteristica);
                              }
                            }}
                            placeholder="Buscar ou adicionar característica..."
                          />
                        </div>
                        {seletorCaracteristicasAberto &&
                          caracteristicasSelecionadas.length < LIMITE_CARACTERISTICAS && (
                            <div className={styles.characteristicsDropdown}>
                              {caracteristicasFiltradas.map((item) => (
                                <button
                                  key={item}
                                  type="button"
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => adicionarCaracteristica(item)}
                                >
                                  <Plus size={14} /> {item}
                                </button>
                              ))}
                              {podeAdicionarPersonalizada && (
                                <button
                                  type="button"
                                  className={styles.customCharacteristic}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => adicionarCaracteristica(buscaCaracteristica)}
                                >
                                  <Plus size={14} /> Adicionar “{buscaCaracteristica.trim().slice(0, 40)}”
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                      <OrientacaoConsumo
                        valor={String(editor.tom_voz || "").length}
                        regra={REGRAS_CONSUMO.caracteristicas}
                      />
                    </div>

                    <label className={styles.field}>
                      <span>Prompt principal</span>
                      <textarea
                        rows={7}
                        value={editor.prompt_sistema || ""}
                        style={estiloCampoConsumo(
                          nivelConsumo(
                            String(editor.prompt_sistema || "").length,
                            REGRAS_CONSUMO.prompt
                          )
                        )}
                        onChange={(event) =>
                          setEditor({ ...editor, prompt_sistema: event.target.value })
                        }
                        placeholder="Explique o papel, limites, oferta e comportamento esperado do agente."
                      />
                      <OrientacaoConsumo
                        valor={String(editor.prompt_sistema || "").length}
                        regra={REGRAS_CONSUMO.prompt}
                      />
                    </label>
                    <label className={styles.field}>
                      <span>Instruções adicionais</span>
                      <textarea
                        rows={4}
                        value={editor.instrucoes || ""}
                        style={estiloCampoConsumo(
                          nivelConsumo(
                            String(editor.instrucoes || "").length,
                            REGRAS_CONSUMO.instrucoes
                          )
                        )}
                        onChange={(event) =>
                          setEditor({ ...editor, instrucoes: event.target.value })
                        }
                        placeholder="Regras específicas do negócio."
                      />
                      <OrientacaoConsumo
                        valor={String(editor.instrucoes || "").length}
                        regra={REGRAS_CONSUMO.instrucoes}
                      />
                    </label>

                    <div className={styles.formGrid} style={{ marginTop: 4 }}>
                      <label className={styles.field}>
                        <span>Contexto recente</span>
                        <input
                          type="number"
                          min={4}
                          max={40}
                          value={editor.max_mensagens_contexto}
                          style={estiloCampoConsumo(
                            nivelConsumo(editor.max_mensagens_contexto, REGRAS_CONSUMO.contexto)
                          )}
                          onChange={(event) => {
                            const valor = Number(event.currentTarget.value);
                            const normalizado = Number.isFinite(valor) ? valor : 0;

                            event.currentTarget.value = String(normalizado);
                            setEditor({
                              ...editor,
                              max_mensagens_contexto: normalizado,
                            });
                          }}
                        />
                        <OrientacaoConsumo
                          valor={editor.max_mensagens_contexto}
                          regra={REGRAS_CONSUMO.contexto}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>Debounce (ms)</span>
                        <input
                          type="number"
                          min={250}
                          max={10000}
                          step={50}
                          value={editor.debounce_ms}
                          onChange={(event) =>
                            setEditor({ ...editor, debounce_ms: Number(event.target.value) })
                          }
                        />
                        <small className={styles.fieldHint}>
                          Não entra no contexto da IA. Apenas define quanto tempo o sistema espera para agrupar mensagens próximas antes de processar.
                        </small>
                      </label>
                      <label className={styles.field}>
                        <span>Tamanho máximo das mensagens</span>
                        <select
                          value={normalizarTamanhoMensagens(editor.metadata_json?.tamanho_mensagens)}
                          onChange={(event) =>
                            setEditor({
                              ...editor,
                              metadata_json: {
                                ...(editor.metadata_json || {}),
                                tamanho_mensagens: normalizarTamanhoMensagens(event.target.value),
                              },
                            })
                          }
                        >
                          {OPCOES_TAMANHO_MENSAGENS.map((opcao) => (
                            <option key={opcao.valor} value={opcao.valor}>
                              {opcao.rotulo} (até {opcao.maximo} caracteres)
                            </option>
                          ))}
                        </select>
                        <small className={styles.fieldHint}>
                          Teto máximo por balão gerado pela IA, sem mínimo obrigatório.
                          Respostas simples continuam curtas. Textos fixos e resultados de ferramentas, como cotação veicular, não são reduzidos.
                        </small>
                      </label>
                    </div>

                    <DelayDinamicoEditor
                      value={delayDinamico}
                      onChange={(delay_dinamico) => {
                        setEditor({
                          ...editor,
                          metadata_json: {
                            ...(editor.metadata_json || {}),
                            delay_dinamico,
                          },
                        });
                      }}
                    />
                    <FollowupInatividadeEditor
                      value={followupInatividade}
                      fallbackTextos={fallbackTextosFollowup}
                      onFallbackTextosChange={atualizarFallbackFollowup}
                      onChange={(followup) => {
                        if (!editor) return;
                        setEditor({
                          ...editor,
                          metadata_json: {
                            ...(editor.metadata_json || {}),
                            followup_inatividade: followup,
                          },
                        });
                      }}
                      onError={(message) => {
                        setErro(message);
                        setSucesso("");
                      }}
                      onSuccess={(message) => {
                        setSucesso(message);
                        setErro("");
                      }}
                    />
                    <div className={styles.scopeHint} style={{ marginTop: 14 }}>
                      <strong>Encerramento por inatividade:</strong> aplica-se somente
                      enquanto este Agente de IA for o responsável pela conversa. Se o
                      atendimento for transferido para um humano, este encerramento deixa
                      de atuar.
                    </div>
                    <label className={styles.checkRow}>
                      <input
                        type="checkbox"
                        checked={encerramentoInatividade.ativo}
                        onChange={(event) => {
                          if (!editor) return;
                          setEditor({
                            ...editor,
                            metadata_json: {
                              ...(editor.metadata_json || {}),
                              encerramento_inatividade: {
                                ...encerramentoInatividade,
                                ativo: event.target.checked,
                              },
                            },
                          });
                        }}
                      />
                      <span>
                        <strong>Encerrar conversa automaticamente por inatividade</strong>
                        <small>
                          Fecha a conversa e o protocolo quando o cliente parar de interagir
                          com este agente. Uma nova mensagem futura poderá iniciar o fluxo
                          novamente.
                        </small>
                      </span>
                    </label>
                    {encerramentoInatividade.ativo && (
                      <div className={styles.formGrid} style={{ marginTop: 10 }}>
                        <label className={styles.field}>
                          <span>Encerrar após</span>
                          <input
                            type="number"
                            min={MIN_ENCERRAMENTO_INATIVIDADE_MINUTOS}
                            max={MAX_ENCERRAMENTO_INATIVIDADE_MINUTOS}
                            step={5}
                            value={encerramentoInatividade.minutos}
                            onChange={(event) => {
                              if (!editor) return;
                              const minutos = Number(event.target.value);
                              setEditor({
                                ...editor,
                                metadata_json: {
                                  ...(editor.metadata_json || {}),
                                  encerramento_inatividade:
                                    normalizarEncerramentoInatividadeAgente({
                                      ...encerramentoInatividade,
                                      minutos,
                                    }),
                                },
                              });
                            }}
                          />
                          <small className={styles.fieldHint}>
                            Minutos de inatividade. O processamento ocorre em ciclos de até
                            5 minutos.
                          </small>
                        </label>
                      </div>
                    )}
                    {followupInatividade.ativo && (
                      <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
                        <label className={styles.checkRow}>
                          <input type="checkbox" checked={janelaFollowup.ativo === true}
                            onChange={(event) => atualizarJanelaFollowup("ativo", event.target.checked)} />
                          <span>
                            <strong>Não executar follow-ups entre os horários</strong>
                            <small>Se uma tentativa cair nesse período, é cancelada e não adiada. As demais mantêm seu horário original, sem acúmulo.</small>
                          </span>
                        </label>
                        {janelaFollowup.ativo === true && (
                          <div className={styles.formGrid}>
                            <label className={styles.field}>
                              <span>Não enviar a partir das</span>
                              <input type="time" value={String(janelaFollowup.inicio || "22:00")}
                                onChange={(event) => atualizarJanelaFollowup("inicio", event.target.value)} />
                            </label>
                            <label className={styles.field}>
                              <span>Voltar a permitir às</span>
                              <input type="time" value={String(janelaFollowup.fim || "07:00")}
                                onChange={(event) => atualizarJanelaFollowup("fim", event.target.value)} />
                            </label>
                            <label className={styles.field}>
                              <span>Fuso horário</span>
                              <select value={String(janelaFollowup.timezone || "America/Sao_Paulo")}
                                onChange={(event) => atualizarJanelaFollowup("timezone", event.target.value)}>
                                {FUSOS_HORARIOS_AMERICA_LATINA.map((fuso) => (
                                  <option key={fuso.value} value={fuso.value}>{fuso.label}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  <div className={styles.panelStack}>
                    <HorarioAtendimentoEditor
                      value={editor.horarios}
                      onChange={(horarios) => setEditor({ ...editor, horarios })}
                    />

                    <section className={styles.panel}>
                      <div className={styles.panelTitle}>
                        <MessageCircle size={18} />
                        <div>
                          <h3>Onde e quando este agente atende</h3>
                          <p>
                            Escolha um ou mais números do WhatsApp e perfis do Instagram.
                          </p>
                        </div>
                      </div>

                      <div className={styles.integracoesHeader}>
                        <span className={styles.fieldHint}>Selecione um ou mais números ou perfis. O agente pode atender WhatsApp e Instagram juntos.</span>
                        <button type="button" className={styles.secondaryButton}
                          disabled={integracoes.length + integracoesInstagram.length === 0 ||
                            (integracoes.every((i) => editor.atende_whatsapp !== false &&
                              (editor.integracoes_whatsapp_ids || []).includes(i.id)) &&
                              integracoesInstagram.every((i) => (editor.integracoes_instagram_ids || []).includes(i.id)))}
                          onClick={selecionarTodasIntegracoes}>Selecionar todas</button>
                      </div>
                      <div className={styles.integracoesLista}>
                        {integracoes.map((item) => (
                          <label key={`whatsapp-${item.id}`} className={styles.checkRow}>
                            <input type="checkbox" checked={editor.atende_whatsapp !== false &&
                              (editor.integracoes_whatsapp_ids || []).includes(item.id)}
                              onChange={() => alternarIntegracao(item.id)} />
                            <MessageCircle size={18} className={styles.integracaoIcone} aria-hidden="true" />
                            <span><strong>{item.nome_conexao || item.phone_number_display_name || "WhatsApp"}</strong>
                              <small>WhatsApp · {item.numero || item.status || "Número configurado"}</small></span>
                          </label>
                        ))}
                        {integracoesInstagram.map((item) => (
                          <label key={`instagram-${item.id}`} className={styles.checkRow}>
                            <input type="checkbox" checked={(editor.integracoes_instagram_ids || []).includes(item.id)}
                              onChange={() => alternarInstagram(item.id)} />
                            <span className={styles.integracaoIcone} aria-hidden="true">@</span>
                            <span><strong>{item.nome_conexao || (item.username ? `@${item.username.replace(/^@/, "")}` : "Instagram")}</strong>
                              <small>Instagram Direct{item.username ? ` · @${item.username.replace(/^@/, "")}` : ""}</small></span>
                          </label>
                        ))}
                        {integracoes.length === 0 && integracoesInstagram.length === 0 && (
                          <div className={styles.scopeHint}>Nenhuma integração cadastrada. Conecte um número ou perfil para habilitar o atendimento.</div>
                        )}
                      </div>
                      {editor.modo_atendimento === "economico" ? (
                        <>
                          <div className={styles.scopeHint}>
                            <strong>Fluxos protegidos pelo agente:</strong> ele só assume quando um destes Fluxos está aguardando uma resposta e o cliente sai do caminho esperado.
                          </div>
                          <label className={styles.checkRow}>
                            <input
                              type="checkbox"
                              checked={todosFluxosEconomico}
                              onChange={() => setEditor({ ...editor, fluxos_ids: [] })}
                            />
                            <span>
                              <strong>Todos os fluxos</strong>
                              <small>Usa este agente como especialista econômico para qualquer Fluxo compatível com a integração.</small>
                            </span>
                          </label>
                          {!todosFluxosEconomico && (
                            <div className={styles.checkList}>
                              {fluxos.map((fluxo) => (
                                <label key={fluxo.id} className={styles.checkRow}>
                                  <input
                                    type="checkbox"
                                    checked={(editor.fluxos_ids || []).includes(fluxo.id)}
                                    onChange={() => alternarFluxo(fluxo.id)}
                                  />
                                  <span>
                                    <strong>{fluxo.nome}</strong>
                                  </span>
                                </label>
                              ))}
                            </div>
                          )}
                          {todosFluxosEconomico && fluxos.length > 0 && (
                            <button
                              type="button"
                              className={styles.secondaryButton}
                              onClick={() => setEditor({ ...editor, fluxos_ids: [fluxos[0].id] })}
                            >
                              Selecionar fluxos específicos
                            </button>
                          )}
                        </>
                      ) : editor.modo_atendimento === "por_fluxo" ? (
                        <>
                          <div className={styles.scopeHint}>
                            <strong>Acionamento pelo Fluxo:</strong> este agente só assume quando for selecionado explicitamente em um bloco Transferir → Agente de IA. Não participa do fallback e não precisa selecionar “Todos os fluxos”.
                          </div>
                        </>
                      ) : (
                        <>
                          <label className={styles.checkRow}>
                            <input
                              type="checkbox"
                              checked={editor.fallback_exclusivo === true}
                              onChange={(event) =>
                                setEditor({ ...editor, fallback_exclusivo: event.target.checked })
                              }
                            />
                            <span>
                              <strong>Fallback exclusivo desta integração</strong>
                              <small>
                                Atende qualquer nova conversa que não tenha sido direcionada por uma palavra-chave para outro agente Geral.
                              </small>
                            </span>
                          </label>

                          <div className={styles.scopeHint}>
                            <strong>Palavras-chave:</strong> usam a mesma lógica dos gatilhos de Fluxo. Na abertura da conversa, uma correspondência tem prioridade sobre o agente fallback.
                          </div>

                          {(editor.gatilhos || []).map((gatilho, indice) => (
                            <div key={gatilho.id || `gatilho-${indice}`} className={styles.knowledgeItem}>
                              <div style={{ flex: 1 }}>
                                <div className={styles.formGrid}>
                                  <label className={styles.field}>
                                    <span>Condição</span>
                                    <select
                                      value={gatilho.condicao}
                                      onChange={(event) =>
                                        atualizarGatilho(indice, {
                                          condicao: event.target.value as CondicaoGatilho,
                                        })
                                      }
                                    >
                                      {CONDICOES_GATILHO.map((opcao) => (
                                        <option key={opcao.valor} value={opcao.valor}>
                                          {opcao.label}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label className={styles.field}>
                                    <span>Palavra ou expressão</span>
                                    <input
                                      value={gatilho.valor}
                                      onChange={(event) =>
                                        atualizarGatilho(indice, { valor: event.target.value })
                                      }
                                      placeholder={
                                        gatilho.condicao === "regex"
                                          ? "Ex.: ^quero (orçamento|preço)$"
                                          : "Ex.: quero orçamento"
                                      }
                                    />
                                    <small className={styles.fieldHint}>
                                      Usada apenas no roteamento inicial. Não é adicionada ao contexto do modelo.
                                    </small>
                                  </label>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => removerGatilho(indice)}
                                title="Remover palavra-chave"
                              >
                                <Trash2 size={15} />
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={adicionarGatilho}
                          >
                            <Plus size={16} /> Adicionar palavra-chave
                          </button>

                        </>
                      )}
                    </section>
                  </div>
                </div>

                <section className={styles.panel}>
                  <div className={styles.panelTitle}>
                    <CheckCircle2 size={18} />
                    <div>
                      <h3>Contingência quando a IA não puder atender</h3>
                      <p>
                        Defina o que o CRM deve fazer quando os tokens de IA acabarem. Você pode manter o atendimento por Fluxo, transferir para uma pessoa ou assumir explicitamente o risco de ficar sem resposta automática.
                      </p>
                    </div>
                  </div>

                  <div className={styles.toolsGrid}>
                    <label
                      className={`${styles.toolCard} ${
                        editor.fallback_tipo === "fluxo" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="fallback_tipo"
                        checked={editor.fallback_tipo === "fluxo"}
                        onChange={() => alterarFallbackTipo("fluxo")}
                      />
                      <strong>Executar um Fluxo</strong>
                      <p>O agente sai de cena e o Fluxo escolhido continua o atendimento sem consumir tokens de IA.</p>
                    </label>
                    <label
                      className={`${styles.toolCard} ${
                        editor.fallback_tipo === "transferir_humano" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="fallback_tipo"
                        checked={editor.fallback_tipo === "transferir_humano"}
                        onChange={() => alterarFallbackTipo("transferir_humano")}
                      />
                      <strong>Transferir atendimento</strong>
                      <p>Usa as mesmas regras do bloco de transferência: fila, atendente específico ou rodízio.</p>
                    </label>
                    <label
                      className={`${styles.toolCard} ${
                        editor.fallback_tipo === "nenhum" ? styles.toolCardActive : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="fallback_tipo"
                        checked={editor.fallback_tipo === "nenhum"}
                        onChange={() => alterarFallbackTipo("nenhum")}
                      />
                      <strong>Sem contingência</strong>
                      <p>Não inicia Fluxo nem transfere. Exige confirmação de responsabilidade antes da ativação.</p>
                    </label>
                  </div>

                  {editor.fallback_tipo === "fluxo" && (
                    <label className={styles.field}>
                      <span>Fluxo de contingência</span>
                      <select
                        value={editor.fallback_fluxo_id || ""}
                        onChange={(event) =>
                          setEditor({ ...editor, fallback_fluxo_id: event.target.value || null })
                        }
                      >
                        <option value="">Selecione um fluxo</option>
                        {fluxos.map((fluxo) => (
                          <option key={fluxo.id} value={fluxo.id}>
                            {fluxo.nome}
                          </option>
                        ))}
                      </select>
                      <small className={styles.fieldHint}>
                        Este Fluxo é iniciado diretamente quando o saldo de IA chegar a zero, sem depender de uma nova palavra-chave.
                      </small>
                    </label>
                  )}

                  {editor.fallback_tipo === "transferir_humano" && (
                    <>
                      <div className={styles.formGrid}>
                        <label className={styles.field}>
                          <span>Destino</span>
                          <select
                            value={transferencia.escopo_fila}
                            onChange={(event) =>
                              atualizarTransferencia({
                                escopo_fila: event.target.value as "setor" | "geral",
                              })
                            }
                          >
                            <option value="geral">Fila geral</option>
                            <option value="setor">Setor específico</option>
                          </select>
                        </label>

                        {transferencia.escopo_fila === "setor" && (
                          <label className={styles.field}>
                            <span>Setor</span>
                            <select
                              value={transferencia.setor_id || ""}
                              onChange={(event) =>
                                atualizarTransferencia({ setor_id: event.target.value || null })
                              }
                            >
                              <option value="">Selecione o setor</option>
                              {setores.map((setor) => (
                                <option key={setor.id} value={setor.id}>
                                  {setor.nome}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>

                      {transferencia.escopo_fila === "setor" && (
                        <div className={styles.formGrid}>
                          <label className={styles.field}>
                            <span>Estratégia de transferência</span>
                            <select
                              value={transferencia.estrategia_transferencia}
                              onChange={(event) =>
                                atualizarTransferencia({
                                  estrategia_transferencia:
                                    event.target.value as EstrategiaTransferencia,
                                })
                              }
                            >
                              <option value="fila_setor">Fila do setor</option>
                              <option value="atendente_especifico">Atendente específico</option>
                              <option value="rodizio_aleatorio">Rodízio aleatório</option>
                              <option value="menos_conversas">Menor número de conversas</option>
                            </select>
                          </label>

                          {transferencia.estrategia_transferencia === "atendente_especifico" && (
                            <label className={styles.field}>
                              <span>Atendente</span>
                              <select
                                value={transferencia.atendente_id || ""}
                                onChange={(event) =>
                                  atualizarTransferencia({
                                    atendente_id: event.target.value || null,
                                  })
                                }
                              >
                                <option value="">Selecione o atendente</option>
                                {atendentes.map((atendente) => (
                                  <option key={atendente.id} value={atendente.id}>
                                    {atendente.nome || atendente.email || "Atendente"}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                        </div>
                      )}

                      {transferencia.escopo_fila === "setor" &&
                        ["rodizio_aleatorio", "menos_conversas"].includes(
                          transferencia.estrategia_transferencia
                        ) && (
                          <label className={styles.checkRow}>
                            <input
                              type="checkbox"
                              checked={transferencia.incluir_administradores_distribuicao}
                              onChange={(event) =>
                                atualizarTransferencia({
                                  incluir_administradores_distribuicao: event.target.checked,
                                })
                              }
                            />
                            <span>
                              <strong>Incluir administradores no rodízio</strong>
                              <small>
                                Administradores ativos também poderão receber automaticamente a conversa.
                              </small>
                            </span>
                          </label>
                        )}

                      <label className={styles.field}>
                        <span>Mensagem padrão de contingência (se não houver confirmação personalizada)</span>
                        <textarea
                          rows={3}
                          value={transferencia.mensagem}
                          onChange={(event) =>
                            atualizarTransferencia({ mensagem: event.target.value })
                          }
                          placeholder={MENSAGEM_TRANSFERENCIA_PADRAO}
                        />
                        <small className={styles.fieldHint}>
                          Você pode apagar o texto para transferir sem enviar mensagem ao cliente. Usada somente na contingência, depois da transferência, quando a confirmação personalizada estiver vazia.
                        </small>
                      </label>
                    </>
                  )}

                  {editor.fallback_tipo === "nenhum" && (
                    <div className={styles.deleteWarning}>
                      <strong>Atenção:</strong> se o saldo de tokens de IA chegar a zero, este agente não terá um Fluxo nem uma transferência para manter o atendimento.
                      <label className={styles.checkRow} style={{ marginTop: 10 }}>
                        <input
                          type="checkbox"
                          checked={editor.fallback_sem_contingencia_aceito === true}
                          onChange={(event) =>
                            setEditor({
                              ...editor,
                              fallback_sem_contingencia_aceito: event.target.checked,
                            })
                          }
                        />
                        <span>
                          <strong>Estou ciente e quero manter o agente sem contingência</strong>
                          <small>
                            Entendo que, sem saldo de IA, o atendimento automático pode ficar sem resposta até os tokens serem restabelecidos ou alguém assumir a conversa.
                          </small>
                        </span>
                      </label>
                    </div>
                  )}

                  <div className={styles.securityNote}>
                    <CheckCircle2 size={17} />
                    <span>
                      Quando um humano assume a conversa, o agente é bloqueado. O saldo oficial de tokens é revalidado antes do processamento da IA.
                    </span>
                  </div>
                </section>

                <section className={styles.panel}>
                  <div className={styles.panelTitle}>
                    <Wrench size={18} />
                    <div>
                      <h3>Ferramentas do agente</h3>
                      <p>Somente as capacidades habilitadas e compatíveis com o nicho da empresa ficam disponíveis para este agente.</p>
                    </div>
                  </div>
                  <div className={styles.scopeHint}>
                    <strong>Consumo de contexto:</strong> ferramentas que a IA pode chamar adicionam uma definição curta somente quando forem relevantes para a mensagem. O registro de interesses é automático e não exige uma chamada extra da IA. Ative somente o necessário.
                  </div>
                  <div className={styles.toolsGrid}>
                            {(
                              [
                                {
                                  valor: "imediato",
                                  titulo: "Agendar imediatamente",
                                  descricao:
                                    "Padrão. Assim que o cliente escolher um dia e horário disponível, o agente cria o agendamento sem perguntas extras.",
                                },
                                {
                                  valor: "apos_confirmacao",
                                  titulo: "Agendar após confirmação",
                                  descricao:
                                    "O agente cumpre a condição configurada, confirma os dados com o cliente e só então cria o agendamento.",
                                },
                                {
                                  valor: "manual",
                                  titulo: "Agendamento manual",
                                  descricao:
                                    "O agente coleta e confirma os dados, mas não cria o agendamento. A conversa é transferida para atendimento humano.",
                                },
                              ] as Array<{
                                valor: ModoExecucaoAgendamento;
                                titulo: string;
                                descricao: string;
                              }>
                            ).map((opcao) => (
                              <label
                                key={opcao.valor}
                                className={`${styles.toolCard} ${
                                  modoExecucaoAgendamento === opcao.valor
                                    ? styles.toolCardActive
                                    : ""
                                }`}
                              >
                                <input
                                  type="radio"
                                  name="modo_execucao_agendamento"
                                  checked={modoExecucaoAgendamento === opcao.valor}
                                  onChange={() =>
                                    atualizarConfigFerramenta(
                                      "criar_agendamento",
                                      "modo_execucao",
                                      opcao.valor,
                                    )
                                  }
                                />
                                <div>
                                  <strong>{opcao.titulo}</strong>
                                  <p>{opcao.descricao}</p>
                                </div>
                              </label>
                            ))}
                          </div>

                          {modoExecucaoAgendamento === "apos_confirmacao" && (
                            <label className={styles.field}>
                              <span>Condição antes da confirmação</span>
                              <textarea
                                rows={4}
                                value={String(
                                  configCriarAgendamento.condicao_confirmacao_prompt || ""
                                )}
                                onChange={(event) =>
                                  atualizarConfigFerramenta(
                                    "criar_agendamento",
                                    "condicao_confirmacao_prompt",
                                    event.target.value,
                                  )
                                }
                                placeholder="Ex.: Antes de confirmar, pergunte a placa do veículo e o modelo. Só peça a confirmação final depois de receber essas informações."
                                maxLength={1800}
                              />
                              <small>
                                O agente deve cumprir esta condição antes de pedir a
                                confirmação final. Se ficar em branco, exige apenas a
                                confirmação explícita do cliente.
                              </small>
                            </label>
                          )}

                          {modoExecucaoAgendamento === "manual" && (
                            <label className={styles.field}>
                              <span>Condição para transferência · opcional</span>
                              <textarea
                                rows={4}
                                value={String(
                                  configCriarAgendamento.condicao_manual_prompt || ""
                                )}
                                onChange={(event) =>
                                  atualizarConfigFerramenta(
                                    "criar_agendamento",
                                    "condicao_manual_prompt",
                                    event.target.value,
                                  )
                                }
                                placeholder="Ex.: Colete placa, modelo do veículo e serviço desejado antes de confirmar e transferir."
                                maxLength={1800}
                              />
                              <small>
                                O agente coleta o que estiver definido aqui, confirma com
                                o cliente e transfere. Ele nunca cria o agendamento nesse
                                modo.
                              </small>
                            </label>
                          )}

                          <div className={styles.formGrid}>
                            <label className={styles.field}>
                              <span>Assunto padrão · opcional</span>
                              <input
                                value={String(configCriarAgendamento.assunto_padrao || "")}
                                onChange={(event) =>
                                  atualizarConfigFerramenta(
                                    "criar_agendamento",
                                    "assunto_padrao",
                                    event.target.value
                                  )
                                }
                                placeholder="Ex.: Demonstração CRM"
                                maxLength={120}
                              />
                              <small>
                                Se ficar em branco, o agente cria o assunto pelo contexto
                                com no máximo 2 palavras.
                              </small>
                            </label>

                            <label className={styles.field}>
                              <span>Responsável da agenda · opcional</span>
                              <select
                                value={String(configCriarAgendamento.responsavel_id || "")}
                                onChange={(event) =>
                                  atualizarConfigFerramenta(
                                    "criar_agendamento",
                                    "responsavel_id",
                                    event.target.value || null
                                  )
                                }
                              >
                                <option value="">Sem responsável</option>
                                {atendentes.map((atendente) => (
                                  <option key={atendente.id} value={atendente.id}>
                                    {atendente.nome || atendente.email || "Usuário"}
                                  </option>
                                ))}
                              </select>
                              <small>
                                {modoExecucaoAgendamento === "manual"
                                  ? "No modo manual, se houver responsável selecionado, a conversa será transferida diretamente para esse usuário. Sem responsável, vai para a fila humana configurada ou fila geral."
                                  : "Se não selecionar ninguém, o agendamento será criado sem responsável."}
                              </small>
                            </label>
                          </div>
                        </>
                      )}
                    </>
                  )}
                  <div className={styles.toolsGrid}>
                    {ferramentasDisponiveis.map((ferramenta) => (
                      <div
                        key={ferramenta.tipo}
                        className={`${styles.toolCard} ${
                          ferramentaAtiva(ferramenta.tipo) ? styles.toolCardActive : ""
                        } ${
                          ferramenta.tipo === "gerar_cotacao_veicular" &&
                          ferramentaAtiva(ferramenta.tipo)
                            ? styles.cotacaoFerramentaExpandida
                            : ""
                        }`}
                      >
                        <label className={styles.toolToggle}>
                          <input
                            type="checkbox"
                            checked={ferramentaAtiva(ferramenta.tipo)}

                            onChange={() => alternarFerramenta(ferramenta.tipo)}
                          />
                          <span className={styles.toggleVisual} />
                        </label>
                        <div>
                          <strong>{ferramenta.titulo}{(ferramenta.tipo==="solicitar_cobranca_integracao"||ferramenta.tipo==="desbloqueio_confianca_integracao")&&<span style={{marginLeft:8,fontSize:11,fontWeight:700,padding:"3px 7px",borderRadius:999,background:"var(--surface-soft, #eef2ff)",border:"1px solid var(--border-color, #dbe2ea)",whiteSpace:"nowrap"}}>Integração externa</span>}</strong>
                          <p>{ferramenta.descricao}</p>
                          {ferramenta.tipo==="gerar_cotacao_veicular" && !cotacaoConfigurada&&(
                            <p style={{marginTop:8,fontSize:12,lineHeight:1.5}}>
                              {cotacaoPendencias.slice(0,1).join(" ") || "Existem planos comerciais com configuração pendente."}
                              {" "}Você pode selecionar somente os planos já configurados; o sistema validará a seleção ao salvar.
                              {" "}<Link href="/cotacoes-veiculares">Configurar cotação</Link>
                            </p>
                          )}
                        </div>
                        {(ferramenta.tipo==="consultar_cliente_integracao"||ferramenta.tipo==="solicitar_cobranca_integracao"||ferramenta.tipo==="desbloqueio_confianca_integracao")&&ferramentaAtiva(ferramenta.tipo)&&(
                          <label className={styles.toolConfigField}><small>{ferramenta.tipo==="consultar_cliente_integracao"?"Fonte da consulta":"Integração externa"}</small>
                            <select className={styles.toolConfigControl} value={String(configFerramenta(ferramenta.tipo).integracao_id||"")} onChange={(event)=>atualizarConfigFerramenta(ferramenta.tipo,"integracao_id",event.target.value)}>
                              {ferramenta.tipo==="consultar_cliente_integracao"
                                ?<option value="">Somente CRM</option>
                                :<option value="">Selecione uma integração</option>}
                              {integracoesClientes.map(item=><option key={item.id} value={item.id}>{item.nome}{item.padrao?" · Padrão":""}</option>)}
                            </select>
                          </label>
                        )}
                        {ferramenta.tipo === "consultar_agenda" &&
                          (ferramentaAtiva("consultar_agenda") || ferramentaAtiva("remarcar_agendamento") || ferramentaAtiva("cancelar_agendamento")) && (
                            <label className={styles.toolConfigField}><small>Origem dos agendamentos</small>
                              <select className={styles.toolConfigControl} value={origemAgendaConfiguradaValor} onChange={(event)=>atualizarOrigemAgendaFerramentas(event.target.value)}>
                                <option value="">Selecione uma agenda ou grupo de distribuição</option>
                                {agendas.length?<optgroup label="Calendários">{agendas.map(a=><option key={a.id} value={`agenda:${a.id}`}>{a.nome}{a.duracao_minutos?` · ${a.duracao_minutos} min`:""}</option>)}</optgroup>:null}
                                {gruposDistribuicao.length?<optgroup label="Grupos de distribuição">{gruposDistribuicao.map(g=><option key={g.id} value={`grupo:${g.id}`}>{g.nome}</option>)}</optgroup>:null}
                              </select>
                            </label>
                          )}
                        {ferramenta.tipo === "palavra_comando" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <div className={styles.toolConfigStack}>
                              <label className={styles.toolConfigField}><small>Palavra-chave</small>
                                <input className={styles.toolConfigControl} value={String(configFerramenta("palavra_comando").palavra_chave||"")} placeholder="#menu" onChange={(event)=>atualizarConfigFerramenta("palavra_comando","palavra_chave",event.target.value)} />
                              </label>
                              <label className={styles.toolConfigField}><small>Fluxo que será iniciado</small>
                                <select className={styles.toolConfigControl} value={String(configFerramenta("palavra_comando").fluxo_id||"")} onChange={(event)=>atualizarConfigFerramenta("palavra_comando","fluxo_id",event.target.value)}>
                                  <option value="">Selecione um fluxo</option>
                                  {fluxos.map((fluxo)=><option key={fluxo.id} value={fluxo.id}>{fluxo.nome}</option>)}
                                </select>
                              </label>
                            </div>
                          )}
                        {ferramenta.tipo === "interpretar_arquivo" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <button type="button" className={styles.secondaryButton}
                              onClick={() => setModalLeituraAberto(true)}
                              style={{ marginTop: 8 }}>
                              <BookOpen size={16} /> Configurar leitura
                            </button>
                          )}
                        {ferramenta.tipo === "criar_agendamento" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <div className={styles.toolConfigStack}>
                              <label className={styles.toolConfigField}><small>Origem dos agendamentos</small>
                                <select className={styles.toolConfigControl} value={origemAgendaConfiguradaValor} onChange={(event)=>atualizarOrigemAgendaFerramentas(event.target.value)}>
                                  <option value="">Selecione uma agenda ou grupo de distribuição</option>
                                  {agendas.length?<optgroup label="Calendários">{agendas.map(a=><option key={a.id} value={`agenda:${a.id}`}>{a.nome}{a.duracao_minutos?` · ${a.duracao_minutos} min`:""}</option>)}</optgroup>:null}
                                  {gruposDistribuicao.length?<optgroup label="Grupos de distribuição">{gruposDistribuicao.map(g=><option key={g.id} value={`grupo:${g.id}`}>{g.nome}</option>)}</optgroup>:null}
                                </select>
                              </label>
                              <TipoAgendamentoFerramentaSelect value={String(configFerramenta(ferramenta.tipo).tipo_id || "")}
                                onChange={(tipoId)=>atualizarConfigFerramenta(ferramenta.tipo,"tipo_id",tipoId)} />
                              <button type="button" className={styles.toolConfigButton} onClick={()=>setModalEstiloAgendamentoAberto(true)}>Estilo de agendamento</button>
                              <small className={styles.toolConfigSummary}>{modoExecucaoAgendamento==="apos_confirmacao"?"Agendar após confirmação":modoExecucaoAgendamento==="manual"?"Agendamento manual":"Agendar imediatamente"}</small>
                            </div>
                          )}
                        {ferramenta.tipo === "enviar_material" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <MateriaisVinculadosEditor
                              titulo="Materiais diretos do agente"
                              value={Array.isArray(configFerramenta("enviar_material").materiais)
                                ? configFerramenta("enviar_material").materiais as MaterialVinculado[]
                                : []}
                              onChange={(materiais) => atualizarConfigFerramenta("enviar_material", "materiais", materiais)}
                              onError={setErro}
                              onSuccess={setSucesso}
                              conhecimentos={editor.conhecimentos.filter(item=>item.ativo!==false)}
                            />
                          )}
                        {ferramenta.tipo === "gerar_cotacao_veicular" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <>
                            <CotacaoPlanosFerramentaEditor
                              config={configFerramenta(ferramenta.tipo)}
                              onChange={(chave, valor) =>
                                atualizarConfigFerramenta(ferramenta.tipo, chave, valor)
                              }
                              onError={setErro}
                            />
                            <CotacaoPosCotacaoEditor
                              config={configFerramenta(ferramenta.tipo)}
                              onChange={(chave, valor) =>
                                atualizarConfigFerramenta(ferramenta.tipo, chave, valor)
                              }
                              onError={setErro}
                              onSuccess={setSucesso}
                            />
                            </>
                          )}
                        {ferramenta.tipo === "transferir_humano" &&
                          ferramentaAtiva(ferramenta.tipo) && (
                            <div className={styles.transferenciaCardConfig}>
                              <label className={styles.field}>
                                <span>Setor de destino</span>
                                <select className={styles.inlineSelect}
                                  value={String(configFerramenta("transferir_humano").setor_id || "")}
                                  onChange={(event) => atualizarConfigFerramenta(
                                    "transferir_humano", "setor_id", event.target.value || null
                                  )}>
                                  <option value="">Fila geral</option>
                                  {setores.map((setor) => (
                                    <option key={setor.id} value={setor.id}>{setor.nome}</option>
                                  ))}
                                </select>
                              </label>
                              {String(configTransferir.estrategia_transferencia || "") === "atendente_especifico" &&
                                Boolean(configTransferir.setor_id) && (
                                <label className={styles.field}>
                                  <span>Responsável</span>
                                  <select value={String(configTransferir.atendente_id || "")}
                                    onChange={(event) => atualizarConfigFerramenta(
                                      "transferir_humano", "atendente_id", event.target.value || null
                                    )}>
                                    <option value="">Selecione o atendente</option>
                                    {atendentes.map((item) => (
                                      <option key={item.id} value={item.id}>{item.nome || item.email || "Atendente"}</option>
                                    ))}
                                  </select>
                                </label>
                              )}
                              <button type="button" className={styles.secondaryButton}
                                onClick={() => setModalMensagensTransferenciaAberto(true)}>
                                <MessageCircle size={16} /> Personalizar mensagens
                              </button>
                            </div>
                          )}
                      </div>
                    ))}
                  </div>
                </section>

                <div className={styles.gridTwo}>
                  <section className={styles.panel}>
                    <div className={styles.panelTitle}>
                      <BookOpen size={18} />
                      <div>
                        <h3>Base de conhecimento</h3>
                        <p>Conteúdo aprovado e pesquisável pelo agente. Materiais e vínculos são organizados em Ferramentas → Enviar material.</p>
                      </div>
                    </div>
                    <div className={styles.scopeHint}>
                      <strong>Como funciona:</strong> cada conhecimento pode ter no máximo 850 caracteres, que é o limite de texto enviado ao modelo por resultado consultado. Para conteúdos maiores, divida o assunto em conhecimentos separados. A base inteira não é enviada em todas as respostas.
                    </div>
                    <div className={styles.knowledgeForm}>
                      <label className={styles.field} style={{ marginBottom: 0 }}>
                        <span>Título do conhecimento</span>
                        <input
                          placeholder="Ex.: Planos e preços"
                          value={novoConhecimento.titulo}
                          style={estiloCampoConsumo(
                            nivelConsumo(
                              novoConhecimento.titulo.length,
                              REGRAS_CONSUMO.conhecimentoTitulo
                            )
                          )}
                          onChange={(event) =>
                            setNovoConhecimento({ ...novoConhecimento, titulo: event.target.value })
                          }
                        />
                        <OrientacaoConsumo
                          valor={novoConhecimento.titulo.length}
                          regra={REGRAS_CONSUMO.conhecimentoTitulo}
                        />
                      </label>
                      <label className={styles.field} style={{ marginBottom: 0 }}>
                        <span>Categoria</span>
                        <input
                          placeholder="Ex.: Comercial"
                          value={novoConhecimento.categoria}
                          onChange={(event) =>
                            setNovoConhecimento({ ...novoConhecimento, categoria: event.target.value })
                          }
                        />
                        <small className={styles.fieldHint}>
                          Ajuda a organizar a base. A categoria não é enviada diretamente ao modelo no trecho consultado.
                        </small>
                      </label>
                      <label
                        className={styles.field}
                        style={{ gridColumn: "1 / -1", marginBottom: 0 }}
                      >
                        <span>Conteúdo · máximo 850 caracteres</span>
                        <textarea
                          rows={5}
                          maxLength={850}
                          placeholder="Conteúdo confiável que o agente pode usar"
                          value={novoConhecimento.conteudo}
                          onChange={(event) =>
                            setNovoConhecimento({ ...novoConhecimento, conteudo: event.target.value })
                          }
                        />
                      </label>
                      <label className={styles.field} style={{ marginBottom: 0 }}>
                        <span>Palavras-chave</span>
                        <input
                          placeholder="Ex.: plano, preço, usuários"
                          value={novoConhecimento.palavras_chave}
                          onChange={(event) =>
                            setNovoConhecimento({
                              ...novoConhecimento,
                              palavras_chave: event.target.value,
                            })
                          }
                        />
                        <small className={styles.fieldHint}>
                          Ajudam na recuperação do conteúdo. Não são adicionadas como um bloco fixo em cada resposta da IA.
                        </small>
                      </label>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={adicionarConhecimento}
                      >
                        <Plus size={16} /> Adicionar conhecimento
                      </button>
                    </div>
                    <div className={styles.knowledgeList}>
                      {(editor.conhecimentos || []).map((item) => (
                        <article key={item.id} className={styles.knowledgeItem}>
                          <div>
                            <strong>{item.titulo}</strong>
                            {item.categoria && <small>{item.categoria}</small>}
                            <p>{item.conteudo}</p>
                          </div>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <button
                              type="button"
                              onClick={() => setConhecimentoEditando(item)}
                              title="Editar conhecimento"
                              style={{ width: "auto", padding: "0 9px", fontSize: 12, fontWeight: 750 }}
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => solicitarExclusaoConhecimento(item)}
                              title="Excluir conhecimento"
                              aria-label={"Excluir conhecimento " + item.titulo}
                              aria-haspopup="dialog"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </article>
                      ))}
                      {!editor.conhecimentos?.length && (
                        <div className={styles.emptyKnowledge}>Nenhum conhecimento cadastrado.</div>
                      )}
                    </div>
                  </section>

                  <section className={styles.panel}>
                    <div className={styles.panelTitle}>
                      <Sparkles size={18} />
                      <div>
                        <h3>Testar agente</h3>
                        <p>Converse com a IA em uma simulação semelhante ao WhatsApp.</p>
                      </div>
                    </div>
                    <div className={styles.testBox}>
                      <div className={styles.scopeHint}>
                        O teste mantém o histórico da sessão para validar continuidade, mostra o consumo real de tokens após cada resposta e não executa ações no CRM.
                      </div>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => setTesteAberto(true)}
                      >
                        <Sparkles size={16} /> Testar conversa
                      </button>
                    </div>
                  </section>
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {modalEstiloAgendamentoAberto && editor && (
        <div className={styles.modalOverlay} role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget)setModalEstiloAgendamentoAberto(false);}}>
          <div className={styles.mensagensModal} role="dialog" aria-modal="true" aria-labelledby="schedule-style-title">
            <div className={styles.mensagensModalHeader}><div><h2 id="schedule-style-title">Estilo de agendamento</h2><p>Defina como o agente conclui um novo agendamento.</p></div>
              <button type="button" className={styles.secondaryButton} aria-label="Fechar" onClick={()=>setModalEstiloAgendamentoAberto(false)}><X size={18}/></button></div>
            <div className={styles.mensagensModalBody}>
              <div className={styles.toolsGrid}>
                {([{valor:"imediato",titulo:"Agendar imediatamente",descricao:"Cria o agendamento assim que o cliente escolher dia e horário."},{valor:"apos_confirmacao",titulo:"Agendar após confirmação",descricao:"Confirma os dados antes de criar o agendamento."},{valor:"manual",titulo:"Agendamento manual",descricao:"Coleta os dados e transfere para atendimento humano."}] as Array<{valor:ModoExecucaoAgendamento;titulo:string;descricao:string}>).map(opcao=>
                  <label key={opcao.valor} className={`${styles.toolCard} ${modoExecucaoAgendamento===opcao.valor?styles.toolCardActive:""}`}>
                    <input type="radio" name="modo_execucao_agendamento_modal" checked={modoExecucaoAgendamento===opcao.valor} onChange={()=>atualizarConfigFerramenta("criar_agendamento","modo_execucao",opcao.valor)}/>
                    <div><strong>{opcao.titulo}</strong><p>{opcao.descricao}</p></div>
                  </label>)}
              </div>
              {modoExecucaoAgendamento==="apos_confirmacao"?<label className={styles.field}><span>Condição antes da confirmação</span><textarea rows={4} maxLength={1800} value={String(configCriarAgendamento.condicao_confirmacao_prompt||"")} onChange={e=>atualizarConfigFerramenta("criar_agendamento","condicao_confirmacao_prompt",e.target.value)}/></label>:null}
              {modoExecucaoAgendamento==="manual"?<label className={styles.field}><span>Condição para transferência · opcional</span><textarea rows={4} maxLength={1800} value={String(configCriarAgendamento.condicao_manual_prompt||"")} onChange={e=>atualizarConfigFerramenta("criar_agendamento","condicao_manual_prompt",e.target.value)}/></label>:null}
              <div className={styles.formGrid}><label className={styles.field}><span>Assunto padrão · opcional</span><input value={String(configCriarAgendamento.assunto_padrao||"")} onChange={e=>atualizarConfigFerramenta("criar_agendamento","assunto_padrao",e.target.value)} /></label>
                <label className={styles.field}><span>Responsável da agenda · opcional</span><select value={String(configCriarAgendamento.responsavel_id||"")} onChange={e=>atualizarConfigFerramenta("criar_agendamento","responsavel_id",e.target.value||null)}><option value="">Sem responsável</option>{atendentes.map(a=><option key={a.id} value={a.id}>{a.nome||a.email||"Usuário"}</option>)}</select></label></div>
            </div>
            <div className={styles.mensagensModalActions}><button type="button" className={styles.secondaryButton} onClick={()=>setModalEstiloAgendamentoAberto(false)}>Concluir edição</button></div>
          </div>
        </div>
      )}

      {modalMensagensTransferenciaAberto && editor && (
        <div className={styles.modalOverlay} role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setModalMensagensTransferenciaAberto(false);
          }}>
          <div className={styles.mensagensModal} role="dialog" aria-modal="true"
            aria-labelledby="transfer-messages-title">
            <div className={styles.mensagensModalHeader}>
              <div>
                <h2 id="transfer-messages-title">Personalizar mensagens de transferência</h2>
                <p>Mensagens opcionais enviadas antes e depois do encaminhamento.</p>
              </div>
              <button type="button" className={styles.secondaryButton}
                aria-label="Fechar" onClick={() => setModalMensagensTransferenciaAberto(false)}><X size={18} /></button>
            </div>
            <div className={styles.mensagensModalBody}>
              <label className={styles.field}>
                <span>Antes da transferência (opcional)</span>
                <textarea rows={4} maxLength={1500} value={mensagensTransferencia.antes}
                  placeholder="Ex.: Participe do nosso grupo para acompanhar novidades."
                  onChange={(event) => atualizarMensagensTransferencia("mensagem_pre_transferencia", event.target.value)} />
                <small className={styles.fieldHint}>Em branco, não envia convite anterior à transferência.</small>
              </label>
              <label className={styles.field}>
                <span>Após a transferência (opcional)</span>
                <textarea rows={4} maxLength={320} value={mensagensTransferencia.depois}
                  placeholder="Ex.: Atendimento encaminhado! Nossa equipe continuará por aqui."
                  onChange={(event) => atualizarMensagensTransferencia("mensagem_pos_transferencia", event.target.value)} />
                <small className={styles.fieldHint}>
                  Em branco, a transferência usa a mensagem padrão do agente.
                  Na contingência, utiliza a mensagem de contingência configurada, se houver.
                </small>
              </label>
              <p className={styles.mensagensModalAviso}>
                Para persistir as alterações, clique em <strong>Salvar</strong> na tela do agente.
              </p>
            </div>
            <div className={styles.mensagensModalActions}>
              <button type="button" className={styles.secondaryButton}
                onClick={() => setModalMensagensTransferenciaAberto(false)}>Concluir edição</button>
            </div>
          </div>
        </div>
      )}

      {conhecimentoParaExcluir && editor && (
        <div
          className={styles.modalOverlay}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) cancelarExclusaoConhecimento();
          }}
        >
          <div
            className={styles.deleteModal}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-knowledge-title"
            aria-describedby="delete-knowledge-description"
          >
            <div className={styles.deleteModalIcon}><AlertTriangle size={24} /></div>
            <div className={styles.deleteModalContent}>
              <span className={styles.deleteEyebrow}>Confirmar exclusão</span>
              <h2 id="delete-knowledge-title">Excluir conhecimento?</h2>
              <p id="delete-knowledge-description">
                Você está prestes a excluir o conhecimento <strong>“{conhecimentoParaExcluir.titulo}”</strong>.
              </p>
              <div className={styles.deleteWarning}>
                Esta ação é permanente. O agente perderá esse conteúdo e os vínculos do conhecimento com materiais serão removidos.
              </div>
              {erroExclusaoConhecimento && (
                <p className={styles.deleteModalError} role="alert">{erroExclusaoConhecimento}</p>
              )}
            </div>
            <div className={styles.deleteModalActions}>
              <button type="button" className={styles.secondaryButton}
                onClick={cancelarExclusaoConhecimento} disabled={excluindoConhecimento} autoFocus>
                Cancelar
              </button>
              <button type="button" className={styles.dangerButton}
                onClick={excluirConhecimentoConfirmado} disabled={excluindoConhecimento}>
                {excluindoConhecimento
                  ? <Loader2 size={17} className={styles.spin} />
                  : <Trash2 size={17} />}
                {excluindoConhecimento ? "Excluindo..." : "Sim, excluir conhecimento"}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmandoExclusao && editor && editor.status !== "ativo" && (
        <div
          className={styles.modalOverlay}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !apagando) setConfirmandoExclusao(false);
          }}
        >
          <div
            className={styles.deleteModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-agent-title"
          >
            <div className={styles.deleteModalIcon}>
              <AlertTriangle size={24} />
            </div>
            <div className={styles.deleteModalContent}>
              <span className={styles.deleteEyebrow}>Exclusão definitiva</span>
              <h2 id="delete-agent-title">Apagar “{editor.nome}”?</h2>
              <p>Esta ação é permanente e não poderá ser desfeita.</p>
              <div className={styles.deleteWarning}>
                Configurações, gatilhos, ferramentas, base de conhecimento, memória e registros técnicos vinculados a este agente serão removidos definitivamente.
              </div>
            </div>
            <div className={styles.deleteModalActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setConfirmandoExclusao(false)}
                disabled={apagando}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={apagarDefinitivamente}
                disabled={apagando}
              >
                {apagando ? <Loader2 size={17} className={styles.spin} /> : <Trash2 size={17} />}
                Apagar definitivamente
              </button>
            </div>
          </div>
        </div>
      )}

      {conhecimentoEditando && editor && (
        <ConhecimentoEditorModal
          agenteId={editor.id}
          conhecimento={conhecimentoEditando}
          onClose={() => setConhecimentoEditando(null)}
          onSaved={aplicarConhecimentoAtualizado}
        />
      )}

      {modalLeituraAberto && editor && (
        <LeituraArquivoFerramentaModal
          value={configFerramenta("interpretar_arquivo").orientacoes}
          onClose={() => setModalLeituraAberto(false)}
          onApply={(orientacoes) => {
            atualizarConfigFerramenta("interpretar_arquivo", "orientacoes", orientacoes);
            setModalLeituraAberto(false);
          }}
        />
      )}

      {testeAberto && editor && (
        <AgenteTesteModal
          agente={{
            id: editor.id,
            nome: editor.nome,
            prompt_sistema: editor.prompt_sistema,
            tom_voz: editor.tom_voz,
            instrucoes: editor.instrucoes,
            max_mensagens_contexto: editor.max_mensagens_contexto,
          }}
          onClose={() => setTesteAberto(false)}
        />
      )}
    </>
  );
}
