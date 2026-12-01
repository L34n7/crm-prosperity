"use client";

import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { escopoInstagramDoFluxo } from "@/lib/instagram/compatibilidade-fluxo";
import {
  normalizarHorarioAtendimentoFluxo,
  validarHorarioAtendimentoFluxo,
  type HorarioAtendimentoFluxo,
} from "@/lib/automacoes/normalizar-configuracao-fluxo";
import {
  escoposIntegracaoConflitam,
  montarEscopoIntegracoesFluxo,
  normalizarEscopoIntegracoesFluxo,
} from "../fluxo-integracoes";
import type {
  EscopoIntegracoesModo,
  Fluxo,
  GatilhoFluxo,
  IntegracaoWhatsappOpcao,
  IntegracaoInstagramOpcao,
} from "../types";

type GatilhoNovoFluxo = {
  valor: string;
  condicao: GatilhoFluxo["condicao"];
  ativo?: boolean;
  instagram_story_id?: string | null;
  instagram_integracao_id?: string | null;
};

type UnidadeInatividade = "minutos" | "horas";

type UseFluxoFormOptions = {
  fluxos: Fluxo[];
  fluxoSelecionado: Fluxo | null;
  setFluxoSelecionado: Dispatch<SetStateAction<Fluxo | null>>;
  integracoesWhatsapp: IntegracaoWhatsappOpcao[];
  integracoesInstagram: IntegracaoInstagramOpcao[];
  limiteIntegracoesWhatsappFluxos: number;
  carregarFluxos: () => Promise<void>;
  gatilhosNovoFluxo: GatilhoNovoFluxo[];
  resetarGatilhosNovoFluxo: () => void;
  resetarNovoGatilho: () => void;
  setGatilhosFluxo: Dispatch<SetStateAction<GatilhoFluxo[]>>;
  carregarGatilhosFluxo: (fluxoId: string) => Promise<void>;
  navegarParaFluxo: (fluxoId: string) => void;
  onErroEdicao: (message: string) => void;
  onErroCriacao: (message: string) => void;
  onClearError: () => void;
  onClearSuccess: () => void;
  onSuccess: (message: string) => void;
};

const MENSAGEM_INATIVIDADE_PADRAO =
  "Como não tivemos retorno, este atendimento será encerrado. Caso precise de ajuda, envie uma nova mensagem.";

export default function useFluxoForm({
  fluxos,
  fluxoSelecionado,
  setFluxoSelecionado,
  integracoesWhatsapp,
  integracoesInstagram,
  limiteIntegracoesWhatsappFluxos,
  carregarFluxos,
  gatilhosNovoFluxo,
  resetarGatilhosNovoFluxo,
  resetarNovoGatilho,
  setGatilhosFluxo,
  carregarGatilhosFluxo,
  navegarParaFluxo,
  onErroEdicao,
  onErroCriacao,
  onClearError,
  onClearSuccess,
  onSuccess,
}: UseFluxoFormOptions) {
  const [abrirCriacao, setAbrirCriacao] = useState(false);
  const [descricaoNovoFluxo, setDescricaoNovoFluxo] = useState("");
  const [novoFluxoNome, setNovoFluxoNome] = useState("");
  const [novoFluxoPadrao, setNovoFluxoPadrao] = useState(false);
  const [
    novoFluxoUmaVezPorConversa,
    setNovoFluxoUmaVezPorConversa,
  ] = useState(false);
  const [
    novoFluxoEscopoIntegracoesModo,
    setNovoFluxoEscopoIntegracoesModo,
  ] = useState<EscopoIntegracoesModo>("todas");
  const [novoFluxoIntegracoesIds, setNovoFluxoIntegracoesIds] = useState<
    string[]
  >([]);

  const [editandoFluxo, setEditandoFluxo] = useState(false);
  const [fluxoEmEdicao, setFluxoEmEdicao] = useState<Fluxo | null>(null);
  const [nomeFluxoEdicao, setNomeFluxoEdicao] = useState("");
  const [descricaoFluxoEdicao, setDescricaoFluxoEdicao] = useState("");
  const [fluxoPadraoEdicao, setFluxoPadraoEdicao] = useState(false);
  const [
    fluxoUmaVezPorConversaEdicao,
    setFluxoUmaVezPorConversaEdicao,
  ] = useState(false);
  const [
    fluxoEscopoIntegracoesModoEdicao,
    setFluxoEscopoIntegracoesModoEdicao,
  ] = useState<EscopoIntegracoesModo>("todas");
  const [fluxoIntegracoesIdsEdicao, setFluxoIntegracoesIdsEdicao] =
    useState<string[]>([]);

  const [
    encerrarInatividadeQuantidade,
    setEncerrarInatividadeQuantidade,
  ] = useState("23");
  const [
    encerrarInatividadeUnidade,
    setEncerrarInatividadeUnidade,
  ] = useState<UnidadeInatividade>("horas");
  const [
    encerrarInatividadeMensagem,
    setEncerrarInatividadeMensagem,
  ] = useState(MENSAGEM_INATIVIDADE_PADRAO);

  const deveMostrarEscopoIntegracoesFluxo =
    limiteIntegracoesWhatsappFluxos > 1 ||
    integracoesWhatsapp.length > 1 ||
    integracoesInstagram.length > 0;

  const idsInstagramDisponiveis = useMemo(
    () => new Set(integracoesInstagram.map((integracao) => integracao.id)),
    [integracoesInstagram]
  );
  const separarEscopo = useCallback((ids: string[]) => ({
    whatsappIds: ids.filter((id) => !idsInstagramDisponiveis.has(id)),
    instagramIds: ids.filter((id) => idsInstagramDisponiveis.has(id)),
  }), [idsInstagramDisponiveis]);

  const conflitoFluxoPadrao = useCallback(
    (fluxo: Fluxo, modo: EscopoIntegracoesModo, ids: string[]) => {
      if (!fluxo.fluxo_padrao || fluxo.status === "arquivado") return false;
      const { whatsappIds, instagramIds } = separarEscopo(ids);
      const temWhatsapp = modo === "todas" || whatsappIds.length > 0;
      const conflitoWhatsapp = temWhatsapp && fluxo.canal === "whatsapp" &&
        escoposIntegracaoConflitam(
          montarEscopoIntegracoesFluxo(modo, whatsappIds),
          normalizarEscopoIntegracoesFluxo(fluxo.configuracao_json)
        );
      const idsInstagramFluxo = escopoInstagramDoFluxo(fluxo.configuracao_json);
      const conflitoInstagram = instagramIds.some((id) => idsInstagramFluxo.includes(id));
      return conflitoWhatsapp || conflitoInstagram;
    },
    [separarEscopo]
  );

  const resetarEncerramentoInatividadePadrao = useCallback(() => {
    setEncerrarInatividadeQuantidade("23");
    setEncerrarInatividadeUnidade("horas");
    setEncerrarInatividadeMensagem(MENSAGEM_INATIVIDADE_PADRAO);
  }, []);

  const alternarIntegracaoEscopoNovoFluxo = useCallback(
    (integracaoId: string) => {
      setNovoFluxoIntegracoesIds((atuais) =>
        atuais.includes(integracaoId)
          ? atuais.filter((id) => id !== integracaoId)
          : [...atuais, integracaoId]
      );
    },
    []
  );

  const alternarIntegracaoEscopoEdicao = useCallback(
    (integracaoId: string) => {
      setFluxoIntegracoesIdsEdicao((atuais) =>
        atuais.includes(integracaoId)
          ? atuais.filter((id) => id !== integracaoId)
          : [...atuais, integracaoId]
      );
    },
    []
  );

  const jaExisteFluxoPadrao = useMemo(() =>
    fluxos.some((fluxo) =>
      conflitoFluxoPadrao(
        fluxo,
        deveMostrarEscopoIntegracoesFluxo ? novoFluxoEscopoIntegracoesModo : "todas",
        deveMostrarEscopoIntegracoesFluxo ? novoFluxoIntegracoesIds : []
      )
    ), [
    conflitoFluxoPadrao, deveMostrarEscopoIntegracoesFluxo,
    fluxos, novoFluxoEscopoIntegracoesModo, novoFluxoIntegracoesIds,
  ]);

  const obterFluxoAlvoEdicao = useCallback(
    () => fluxoEmEdicao || fluxoSelecionado,
    [fluxoEmEdicao, fluxoSelecionado]
  );

  const existeOutroFluxoPadraoNaEmpresa = useCallback(() => {
    const fluxoParaEditar = obterFluxoAlvoEdicao();
    if (!fluxoParaEditar) return false;
    return fluxos.some((fluxo) => fluxo.id !== fluxoParaEditar.id &&
      conflitoFluxoPadrao(
        fluxo,
        deveMostrarEscopoIntegracoesFluxo ? fluxoEscopoIntegracoesModoEdicao : "todas",
        deveMostrarEscopoIntegracoesFluxo ? fluxoIntegracoesIdsEdicao : []
      )
    );
  }, [
    conflitoFluxoPadrao, deveMostrarEscopoIntegracoesFluxo,
    fluxoEscopoIntegracoesModoEdicao, fluxoIntegracoesIdsEdicao,
    fluxos, obterFluxoAlvoEdicao,
  ]);

  const abrirCriacaoFluxo = useCallback(() => {
    onErroCriacao("");
    setNovoFluxoNome("");
    setDescricaoNovoFluxo("");
    setNovoFluxoPadrao(false);
    setNovoFluxoUmaVezPorConversa(false);
    setNovoFluxoEscopoIntegracoesModo("todas");
    setNovoFluxoIntegracoesIds([]);
    resetarGatilhosNovoFluxo();
    resetarNovoGatilho();
    resetarEncerramentoInatividadePadrao();
    setAbrirCriacao(true);
  }, [
    onErroCriacao,
    resetarEncerramentoInatividadePadrao,
    resetarGatilhosNovoFluxo,
    resetarNovoGatilho,
  ]);

  const fecharCriacaoFluxo = useCallback(() => {
    onErroCriacao("");
    setAbrirCriacao(false);
  }, [onErroCriacao]);

  const criarFluxoRapido = useCallback(async (horarioAtendimento: HorarioAtendimentoFluxo) => {
    try {
      onClearError();
      onErroEdicao("");
      onClearSuccess();
      onErroCriacao("");

      const nome = novoFluxoNome.trim();

      if (!nome) {
        onErroCriacao("Informe o nome do fluxo.");
        return;
      }

      const horarioNormalizado = normalizarHorarioAtendimentoFluxo(
        horarioAtendimento
      );
      const erroHorario = validarHorarioAtendimentoFluxo(horarioNormalizado);
      if (erroHorario) {
        onErroCriacao(erroHorario);
        return;
      }

      if (novoFluxoPadrao && jaExisteFluxoPadrao) {
        onErroCriacao(
          "Uma ou mais integrações selecionadas já possuem outro fluxo padrão. Cada integração pode ter apenas 1 fluxo padrão."
        );
        return;
      }

      const fluxoPadraoFinal = novoFluxoPadrao;
      const gatilhosValidos = gatilhosNovoFluxo.filter((gatilho) =>
        String(gatilho.valor || "").trim() || Boolean(gatilho.instagram_story_id)
      );

      if (!fluxoPadraoFinal && gatilhosValidos.length === 0) {
        onErroCriacao(
          "Adicione uma palavra-chave ou Story para iniciar o fluxo."
        );
        return;
      }

      const quantidadeInformada = Number(encerrarInatividadeQuantidade || 0);
      const segundosInatividade =
        encerrarInatividadeUnidade === "horas"
          ? quantidadeInformada * 60 * 60
          : quantidadeInformada * 60;

      if (!Number.isFinite(segundosInatividade) || quantidadeInformada <= 0) {
        onErroCriacao(
          "Informe um tempo válido para o encerramento por inatividade."
        );
        return;
      }

      if (segundosInatividade < 5 * 60) {
        onErroCriacao(
          "O tempo mínimo para encerramento por inatividade é de 5 minutos."
        );
        return;
      }

      if (segundosInatividade > 23 * 60 * 60) {
        onErroCriacao(
          "O tempo máximo para encerramento por inatividade é de 23 horas."
        );
        return;
      }

      const { whatsappIds, instagramIds } = separarEscopo(
        deveMostrarEscopoIntegracoesFluxo && novoFluxoEscopoIntegracoesModo === "selecionadas"
          ? novoFluxoIntegracoesIds : []
      );
      const escopoIntegracoes = montarEscopoIntegracoesFluxo(
        deveMostrarEscopoIntegracoesFluxo ? novoFluxoEscopoIntegracoesModo : "todas",
        whatsappIds
      );

      if (
        deveMostrarEscopoIntegracoesFluxo &&
        novoFluxoEscopoIntegracoesModo === "selecionadas" &&
        whatsappIds.length + instagramIds.length === 0
      ) {
        onErroCriacao("Selecione pelo menos uma integração WhatsApp ou Instagram.");
        return;
      }

      const res = await fetch("/api/automacoes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome,
          descricao: descricaoNovoFluxo,
          canal: novoFluxoEscopoIntegracoesModo === "selecionadas" && whatsappIds.length === 0 && instagramIds.length > 0 ? "instagram" : "whatsapp",
          status: "rascunho",
          fluxo_padrao: fluxoPadraoFinal,
          gatilhos: fluxoPadraoFinal
            ? []
            : gatilhosValidos.map((gatilho) => ({
                tipo_gatilho: "palavra_chave",
                valor: gatilho.valor,
                condicao: gatilho.condicao,
                ativo: gatilho.ativo !== false,
                instagram_story_id:gatilho.instagram_story_id||null,
                instagram_integracao_id:gatilho.instagram_integracao_id||null,
              })),
          configuracao_json: {
            executar_apenas_uma_vez_por_conversa:
              novoFluxoUmaVezPorConversa,
            integracoes_whatsapp: escopoIntegracoes,
            integracoes_instagram: { ids: instagramIds },
            horario_atendimento: horarioNormalizado,
            encerramento_inatividade: {
              ativo: true,
              tempo_quantidade: quantidadeInformada,
              tempo_unidade: encerrarInatividadeUnidade,
              mensagem: encerrarInatividadeMensagem.trim(),
            },
          },
        }),
      });

      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao criar fluxo.");
      }

      const fluxoCriado = json.fluxo as Fluxo;

      setNovoFluxoNome("");
      setDescricaoNovoFluxo("");
      resetarGatilhosNovoFluxo();
      setNovoFluxoPadrao(false);
      setNovoFluxoEscopoIntegracoesModo("todas");
      setNovoFluxoIntegracoesIds([]);
      resetarNovoGatilho();
      resetarEncerramentoInatividadePadrao();
      setAbrirCriacao(false);

      onSuccess("Fluxo criado com sucesso.");
      await carregarFluxos();
      setFluxoSelecionado(fluxoCriado);
      navegarParaFluxo(fluxoCriado.id);
    } catch (error: unknown) {
      onErroCriacao(
        error instanceof Error ? error.message : "Erro ao criar fluxo."
      );
    }
  }, [
    carregarFluxos,
    descricaoNovoFluxo,
    deveMostrarEscopoIntegracoesFluxo,
    encerrarInatividadeMensagem,
    encerrarInatividadeQuantidade,
    encerrarInatividadeUnidade,
    gatilhosNovoFluxo,
    jaExisteFluxoPadrao,
    navegarParaFluxo,
    novoFluxoEscopoIntegracoesModo,
    novoFluxoIntegracoesIds,
    novoFluxoNome,
    novoFluxoPadrao,
    novoFluxoUmaVezPorConversa,
    separarEscopo,
    onClearError,
    onClearSuccess,
    onErroCriacao,
    onErroEdicao,
    onSuccess,
    resetarEncerramentoInatividadePadrao,
    resetarGatilhosNovoFluxo,
    resetarNovoGatilho,
    setFluxoSelecionado,
  ]);

  const abrirEdicaoFluxo = useCallback(
    (fluxoAlvo?: Fluxo) => {
      const fluxoParaEditar = fluxoAlvo || fluxoSelecionado;
      if (!fluxoParaEditar) return;

      onErroEdicao("");
      onClearError();
      setFluxoEmEdicao(fluxoParaEditar);
      setFluxoSelecionado(fluxoParaEditar);
      navegarParaFluxo(fluxoParaEditar.id);
      setEditandoFluxo(true);
      setNomeFluxoEdicao(fluxoParaEditar.nome || "");
      setDescricaoFluxoEdicao(fluxoParaEditar.descricao || "");
      setFluxoPadraoEdicao(Boolean(fluxoParaEditar.fluxo_padrao));

      const config = fluxoParaEditar.configuracao_json || {};
      setFluxoUmaVezPorConversaEdicao(
        config.executar_apenas_uma_vez_por_conversa === true
      );
      const escopoIntegracoes = normalizarEscopoIntegracoesFluxo(config);
      const idsInstagram = escopoInstagramDoFluxo(config);
      const idsLegadosInstagram = fluxoParaEditar.canal === "instagram" && !idsInstagram.length
        ? integracoesInstagram.slice(0, 1).map((integracao) => integracao.id)
        : idsInstagram;
      setFluxoEscopoIntegracoesModoEdicao(
        idsLegadosInstagram.length ? "selecionadas" : escopoIntegracoes.modo
      );
      setFluxoIntegracoesIdsEdicao([...escopoIntegracoes.ids, ...idsLegadosInstagram]);

      const encerramento = config.encerramento_inatividade || {};
      const unidadeEncerramento: UnidadeInatividade =
        encerramento.tempo_unidade === "minutos" ? "minutos" : "horas";
      const quantidadePadraoEncerramento =
        unidadeEncerramento === "minutos" ? 1380 : 23;

      setEncerrarInatividadeQuantidade(
        String(encerramento.tempo_quantidade || quantidadePadraoEncerramento)
      );
      setEncerrarInatividadeUnidade(unidadeEncerramento);
      setEncerrarInatividadeMensagem(
        String(encerramento.mensagem || MENSAGEM_INATIVIDADE_PADRAO)
      );

      resetarNovoGatilho();

      if (fluxoParaEditar.fluxo_padrao) {
        setGatilhosFluxo([]);
      } else {
        void carregarGatilhosFluxo(fluxoParaEditar.id);
      }
    },
    [
      carregarGatilhosFluxo,
      integracoesInstagram,
      fluxoSelecionado,
      navegarParaFluxo,
      onClearError,
      onErroEdicao,
      resetarNovoGatilho,
      setFluxoSelecionado,
      setGatilhosFluxo,
    ]
  );

  const fecharEdicaoFluxo = useCallback(() => {
    onErroEdicao("");
    setEditandoFluxo(false);
    setFluxoEmEdicao(null);
  }, [onErroEdicao]);

  const salvarEdicaoFluxo = useCallback(async (horarioAtendimento: HorarioAtendimentoFluxo) => {
    const fluxoParaEditar = obterFluxoAlvoEdicao();
    if (!fluxoParaEditar) return;

    const horarioNormalizado = normalizarHorarioAtendimentoFluxo(
      horarioAtendimento
    );
    const erroHorario = validarHorarioAtendimentoFluxo(horarioNormalizado);
    if (erroHorario) {
      onErroEdicao(erroHorario);
      return;
    }

    const quantidadeInformada = Number(encerrarInatividadeQuantidade || 0);
    const segundosInatividade =
      encerrarInatividadeUnidade === "horas"
        ? quantidadeInformada * 60 * 60
        : quantidadeInformada * 60;

    if (!Number.isFinite(segundosInatividade) || quantidadeInformada <= 0) {
      onErroEdicao(
        "Informe um tempo válido para o encerramento por inatividade."
      );
      return;
    }

    if (segundosInatividade < 5 * 60) {
      onErroEdicao(
        "O tempo mínimo para encerramento por inatividade é de 5 minutos."
      );
      return;
    }

    if (segundosInatividade > 23 * 60 * 60) {
      onErroEdicao(
        "O tempo máximo para encerramento por inatividade é de 23 horas."
      );
      return;
    }

    const { whatsappIds, instagramIds } = separarEscopo(
      deveMostrarEscopoIntegracoesFluxo && fluxoEscopoIntegracoesModoEdicao === "selecionadas"
        ? fluxoIntegracoesIdsEdicao : []
    );
    const escopoIntegracoes = montarEscopoIntegracoesFluxo(
      deveMostrarEscopoIntegracoesFluxo ? fluxoEscopoIntegracoesModoEdicao : "todas",
      whatsappIds
    );

    if (
      deveMostrarEscopoIntegracoesFluxo &&
      fluxoEscopoIntegracoesModoEdicao === "selecionadas" &&
      whatsappIds.length + instagramIds.length === 0
    ) {
      onErroEdicao("Selecione pelo menos uma integração WhatsApp ou Instagram.");
      return;
    }

    if (fluxoPadraoEdicao && existeOutroFluxoPadraoNaEmpresa()) {
      onErroEdicao(
        "Uma ou mais integrações selecionadas já possuem outro fluxo padrão. Cada integração pode ter apenas 1 fluxo padrão."
      );
      return;
    }

    try {
      onClearError();
      onClearSuccess();

      const res = await fetch("/api/automacoes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: fluxoParaEditar.id,
          nome: nomeFluxoEdicao,
          canal: fluxoEscopoIntegracoesModoEdicao === "selecionadas" && whatsappIds.length === 0 && instagramIds.length > 0 ? "instagram" : "whatsapp",
          descricao: descricaoFluxoEdicao,
          fluxo_padrao: fluxoPadraoEdicao,
          configuracao_json: {
            ...(fluxoParaEditar.configuracao_json || {}),
            executar_apenas_uma_vez_por_conversa:
              fluxoUmaVezPorConversaEdicao,
            integracoes_whatsapp: escopoIntegracoes,
            integracoes_instagram: { ids: instagramIds },
            horario_atendimento: horarioNormalizado,
            encerramento_inatividade: {
              ativo: true,
              tempo_quantidade: quantidadeInformada,
              tempo_unidade: encerrarInatividadeUnidade,
              mensagem: encerrarInatividadeMensagem.trim(),
            },
          },
        }),
      });

      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao editar fluxo.");
      }

      onSuccess("Fluxo atualizado com sucesso.");
      setEditandoFluxo(false);
      setFluxoEmEdicao(null);
      setFluxoSelecionado(json.fluxo);
      await carregarFluxos();
    } catch (error: unknown) {
      onErroEdicao(
        error instanceof Error ? error.message : "Erro ao editar fluxo."
      );
    }
  }, [
    carregarFluxos,
    descricaoFluxoEdicao,
    deveMostrarEscopoIntegracoesFluxo,
    encerrarInatividadeMensagem,
    encerrarInatividadeQuantidade,
    encerrarInatividadeUnidade,
    fluxoEscopoIntegracoesModoEdicao,
    fluxoIntegracoesIdsEdicao,
    fluxoPadraoEdicao,
    fluxoUmaVezPorConversaEdicao,
    separarEscopo,
    existeOutroFluxoPadraoNaEmpresa,
    nomeFluxoEdicao,
    obterFluxoAlvoEdicao,
    onClearError,
    onClearSuccess,
    onSuccess,
    onErroEdicao,
    setFluxoSelecionado,
  ]);

  const obterLimitesInatividade = useCallback(
    (unidade: UnidadeInatividade) =>
      unidade === "horas"
        ? { min: 1, max: 23 }
        : { min: 5, max: 1380 },
    []
  );

  const limitarQuantidadeInatividade = useCallback(
    (valor: string, unidade: UnidadeInatividade) => {
      const somenteNumeros = valor.replace(/\D/g, "");
      if (!somenteNumeros) return "";

      const numero = Number(somenteNumeros);
      const limites = obterLimitesInatividade(unidade);

      if (!Number.isFinite(numero)) return "";
      if (numero > limites.max) return String(limites.max);

      return String(numero);
    },
    [obterLimitesInatividade]
  );

  const corrigirQuantidadeMinimaInatividade = useCallback(
    (valor: string, unidade: UnidadeInatividade) => {
      const numero = Number(valor || 0);
      const limites = obterLimitesInatividade(unidade);

      if (!Number.isFinite(numero) || numero < limites.min) {
        return String(limites.min);
      }

      if (numero > limites.max) return String(limites.max);
      return String(numero);
    },
    [obterLimitesInatividade]
  );

  return {
    abrirCriacao,
    descricaoNovoFluxo,
    setDescricaoNovoFluxo,
    novoFluxoNome,
    setNovoFluxoNome,
    novoFluxoPadrao,
    setNovoFluxoPadrao,
    novoFluxoUmaVezPorConversa,
    setNovoFluxoUmaVezPorConversa,
    novoFluxoEscopoIntegracoesModo,
    setNovoFluxoEscopoIntegracoesModo,
    novoFluxoIntegracoesIds,
    setNovoFluxoIntegracoesIds,
    deveMostrarEscopoIntegracoesFluxo,
    jaExisteFluxoPadrao,
    alternarIntegracaoEscopoNovoFluxo,
    abrirCriacaoFluxo,
    fecharCriacaoFluxo,
    criarFluxoRapido,
    editandoFluxo,
    fluxoEmEdicao,
    nomeFluxoEdicao,
    setNomeFluxoEdicao,
    descricaoFluxoEdicao,
    setDescricaoFluxoEdicao,
    fluxoPadraoEdicao,
    setFluxoPadraoEdicao,
    fluxoUmaVezPorConversaEdicao,
    setFluxoUmaVezPorConversaEdicao,
    fluxoEscopoIntegracoesModoEdicao,
    setFluxoEscopoIntegracoesModoEdicao,
    fluxoIntegracoesIdsEdicao,
    setFluxoIntegracoesIdsEdicao,
    alternarIntegracaoEscopoEdicao,
    existeOutroFluxoPadraoNaEmpresa,
    abrirEdicaoFluxo,
    fecharEdicaoFluxo,
    salvarEdicaoFluxo,
    encerrarInatividadeQuantidade,
    setEncerrarInatividadeQuantidade,
    encerrarInatividadeUnidade,
    setEncerrarInatividadeUnidade,
    encerrarInatividadeMensagem,
    setEncerrarInatividadeMensagem,
    resetarEncerramentoInatividadePadrao,
    limitarQuantidadeInatividade,
    corrigirQuantidadeMinimaInatividade,
  };
}
