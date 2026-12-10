"use client";

import { useCallback, useState } from "react";
import type {
  AgendaGrupoDistribuicaoOpcao,
  AgendaOpcao,
  AgenteIaOpcao,
  AtendenteOpcao,
  IntegracaoWhatsappOpcao,
  IntegracaoInstagramOpcao,
  SetorOpcao,
  TemplateWhatsappOpcao,
} from "../types";

type UseFluxoResourcesOptions = {
  onError: (mensagem: string) => void;
};

function templateWhatsappAprovado(template?: TemplateWhatsappOpcao | null) {
  return String(template?.status || "").trim().toUpperCase() === "APPROVED";
}

export default function useFluxoResources({
  onError,
}: UseFluxoResourcesOptions) {
  const [templatesWhatsapp, setTemplatesWhatsapp] = useState<
    TemplateWhatsappOpcao[]
  >([]);
  const [carregandoTemplatesWhatsapp, setCarregandoTemplatesWhatsapp] =
    useState(false);

  const [integracoesWhatsapp, setIntegracoesWhatsapp] = useState<
    IntegracaoWhatsappOpcao[]
  >([]);
  const [integracoesInstagram, setIntegracoesInstagram] = useState<IntegracaoInstagramOpcao[]>([]);
  const [carregandoIntegracoesInstagram, setCarregandoIntegracoesInstagram] = useState(false);
  const [limiteIntegracoesWhatsappFluxos, setLimiteIntegracoesWhatsappFluxos] =
    useState(1);
  const [carregandoIntegracoesWhatsapp, setCarregandoIntegracoesWhatsapp] =
    useState(false);

  const [agendasOpcoes, setAgendasOpcoes] = useState<AgendaOpcao[]>([]);
  const [carregandoAgendasOpcoes, setCarregandoAgendasOpcoes] = useState(false);
  const [gruposDistribuicaoAgenda, setGruposDistribuicaoAgenda] = useState<
    AgendaGrupoDistribuicaoOpcao[]
  >([]);
  const [responsaveisAgenda, setResponsaveisAgenda] = useState<
    AtendenteOpcao[]
  >([]);

  const [agentesIa, setAgentesIa] = useState<AgenteIaOpcao[]>([]);
  const [carregandoAgentesIa, setCarregandoAgentesIa] = useState(false);

  const [setores, setSetores] = useState<SetorOpcao[]>([]);
  const [atendentes, setAtendentes] = useState<AtendenteOpcao[]>([]);
  const [carregandoSetores, setCarregandoSetores] = useState(false);

  const carregarTemplatesWhatsapp = useCallback(async () => {
    try {
      setCarregandoTemplatesWhatsapp(true);

      const res = await fetch("/api/whatsapp/templates?status=APPROVED", {
        cache: "no-store",
      });

      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao carregar templates.");
      }

      const templatesRecebidos = Array.isArray(json.templates)
        ? json.templates
        : Array.isArray(json.data)
        ? json.data
        : [];

      setTemplatesWhatsapp(
        templatesRecebidos.filter((template: TemplateWhatsappOpcao) =>
          templateWhatsappAprovado(template)
        )
      );
    } catch (error: unknown) {
      onError(
        error instanceof Error
          ? error.message
          : "Erro ao carregar templates."
      );
    } finally {
      setCarregandoTemplatesWhatsapp(false);
    }
  }, [onError]);

  const carregarIntegracoesWhatsapp = useCallback(async () => {
    try {
      setCarregandoIntegracoesWhatsapp(true);

      const res = await fetch("/api/integracoes-whatsapp/listar", {
        cache: "no-store",
      });
      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao carregar integrações WhatsApp.");
      }

      const lista = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.integracoes)
        ? json.integracoes
        : [];

      setIntegracoesWhatsapp(lista);
      setLimiteIntegracoesWhatsappFluxos(
        Math.max(1, Number(json.limite_integracoes_whatsapp || 1))
      );
    } catch (error: unknown) {
      onError(
        error instanceof Error
          ? error.message
          : "Erro ao carregar integrações WhatsApp."
      );
    } finally {
      setCarregandoIntegracoesWhatsapp(false);
    }
  }, [onError]);

  const carregarIntegracoesInstagram = useCallback(async () => {
    setCarregandoIntegracoesInstagram(true);
    try {
      const resposta = await fetch("/api/integracoes-instagram", { cache: "no-store" });
      // O recurso Instagram permanece restrito à empresa piloto.
      if (resposta.status === 403 || resposta.status === 404) {
        setIntegracoesInstagram([]);
        return;
      }
      const json = await resposta.json();
      if (!resposta.ok || !json.ok) {
        throw new Error(json.error || "Não foi possível carregar as integrações Instagram.");
      }
      setIntegracoesInstagram(
        (Array.isArray(json.integracoes) ? json.integracoes : [])
          .filter((item: IntegracaoInstagramOpcao) => item.status === "ativa")
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : "Falha ao carregar Instagram.");
    } finally {
      setCarregandoIntegracoesInstagram(false);
    }
  }, [onError]);

  const carregarAgendasOpcoes = useCallback(async () => {
    try {
      setCarregandoAgendasOpcoes(true);

      const [res, resResponsaveis] = await Promise.all([
        fetch("/api/agendas/opcoes", {
          cache: "no-store",
        }),
        fetch("/api/agendas/responsaveis", {
          cache: "no-store",
        }),
      ]);

      const [json, jsonResponsaveis] = await Promise.all([
        res.json(),
        resResponsaveis.json(),
      ]);

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao carregar agendas.");
      }
      if (!resResponsaveis.ok || !jsonResponsaveis.ok) {
        throw new Error(
          jsonResponsaveis.error || "Erro ao carregar responsáveis da agenda."
        );
      }

      setAgendasOpcoes(json.agendas || []);
      setGruposDistribuicaoAgenda(json.grupos_distribuicao || []);
      setResponsaveisAgenda(
        (jsonResponsaveis.responsaveis || []).map(
          (responsavel: { id: string; nome: string; email?: string | null }) => ({
            ...responsavel,
            setor_ids: [],
          })
        )
      );
    } catch (error: unknown) {
      onError(
        error instanceof Error ? error.message : "Erro ao carregar agendas."
      );
    } finally {
      setCarregandoAgendasOpcoes(false);
    }
  }, [onError]);

  const carregarAgentesIa = useCallback(async () => {
    try {
      setCarregandoAgentesIa(true);
      const res = await fetch("/api/agentes-ia", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao carregar agentes de IA.");
      }
      setAgentesIa(
        (Array.isArray(json.agentes) ? json.agentes : [])
          .filter(
            (item: AgenteIaOpcao) =>
              item.status === "ativo" && item.atende_whatsapp !== false,
          )
          .map((item: AgenteIaOpcao) => ({
            id: item.id,
            nome: item.nome,
            status: item.status,
            atende_whatsapp: item.atende_whatsapp,
            integracoes_whatsapp_ids: Array.isArray(item.integracoes_whatsapp_ids)
              ? item.integracoes_whatsapp_ids
              : [],
          })),
      );
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Erro ao carregar agentes de IA.",
      );
    } finally {
      setCarregandoAgentesIa(false);
    }
  }, [onError]);

  const carregarSetores = useCallback(async () => {
    try {
      setCarregandoSetores(true);

      const res = await fetch("/api/setores/opcoes", {
        cache: "no-store",
      });

      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao carregar setores.");
      }

      setSetores(json.setores || []);
      setAtendentes(json.atendentes || []);
    } catch (error: unknown) {
      onError(
        error instanceof Error ? error.message : "Erro ao carregar setores."
      );
    } finally {
      setCarregandoSetores(false);
    }
  }, [onError]);

  return {
    templatesWhatsapp,
    carregandoTemplatesWhatsapp,
    carregarTemplatesWhatsapp,
    integracoesWhatsapp,
    integracoesInstagram,
    carregandoIntegracoesInstagram,
    carregarIntegracoesInstagram,
    limiteIntegracoesWhatsappFluxos,
    carregandoIntegracoesWhatsapp,
    carregarIntegracoesWhatsapp,
    agendasOpcoes,
    gruposDistribuicaoAgenda,
    responsaveisAgenda,
    carregandoAgendasOpcoes,
    carregarAgendasOpcoes,
    agentesIa,
    carregandoAgentesIa,
    carregarAgentesIa,
    setores,
    atendentes,
    carregandoSetores,
    carregarSetores,
  };
}
