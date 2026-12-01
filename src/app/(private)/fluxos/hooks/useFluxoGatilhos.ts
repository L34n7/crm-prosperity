"use client";

import { useCallback, useState } from "react";
import type { Fluxo, GatilhoFluxo } from "../types";

type GatilhoNovoFluxo = {
  valor: string;
  condicao: GatilhoFluxo["condicao"];
  ativo?: boolean;
  instagram_story_id?: string | null;
  instagram_integracao_id?: string | null;
};

type UseFluxoGatilhosOptions = {
  podeGerenciarGatilhos: boolean;
  onErroEdicao: (message: string) => void;
  onErroCriacao: (message: string) => void;
  onSuccess: (message: string) => void;
};

export default function useFluxoGatilhos({
  podeGerenciarGatilhos,
  onErroEdicao,
  onErroCriacao,
  onSuccess,
}: UseFluxoGatilhosOptions) {
  const [gatilhosFluxo, setGatilhosFluxo] = useState<GatilhoFluxo[]>([]);
  const [novoGatilhoValor, setNovoGatilhoValor] = useState("");
  const [novoGatilhoCondicao, setNovoGatilhoCondicao] =
    useState<GatilhoFluxo["condicao"]>("contem");
  const [novoGatilhoStory,setNovoGatilhoStory]=useState("");
  const [gatilhosNovoFluxo, setGatilhosNovoFluxo] = useState<
    GatilhoNovoFluxo[]
  >([]);

  const carregarGatilhosFluxo = useCallback(
    async (fluxoId: string) => {
      try {
        const res = await fetch(`/api/automacoes/${fluxoId}/gatilhos`, {
          cache: "no-store",
        });

        const json = await res.json();

        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Erro ao carregar gatilhos.");
        }

        setGatilhosFluxo(json.gatilhos || []);
      } catch (error: unknown) {
        onErroEdicao(
          error instanceof Error
            ? error.message
            : "Erro ao carregar gatilhos."
        );
      }
    },
    [onErroEdicao]
  );

  const criarGatilhoFluxo = useCallback(
    async (fluxoAlvoEdicao: Fluxo | null) => {
    if (!podeGerenciarGatilhos) {
      onErroEdicao("Você não tem permissão para gerenciar gatilhos.");
      return;
    }

    if (!fluxoAlvoEdicao) return;

    try {
      onErroEdicao("");

      const valor = novoGatilhoValor.trim();

      if (!valor && !novoGatilhoStory) {
        onErroEdicao("Informe uma palavra-chave ou selecione um Story.");
        return;
      }
      const [integracaoStoryId,storyId]=novoGatilhoStory?novoGatilhoStory.split("|",2):["",""];

      const res = await fetch(
        `/api/automacoes/${fluxoAlvoEdicao.id}/gatilhos`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            tipo_gatilho: "palavra_chave",
            valor,
            condicao: novoGatilhoCondicao,
            instagram_integracao_id:integracaoStoryId||null,
            instagram_story_id:storyId||null,
          }),
        }
      );

      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Erro ao criar gatilho.");
      }

      setNovoGatilhoValor("");
      setNovoGatilhoCondicao("contem");
      setNovoGatilhoStory("");
      onSuccess("Gatilho criado com sucesso.");
      await carregarGatilhosFluxo(fluxoAlvoEdicao.id);
    } catch (error: unknown) {
      onErroEdicao(
        error instanceof Error ? error.message : "Erro ao criar gatilho."
      );
    }
  }, [
    carregarGatilhosFluxo,
    novoGatilhoCondicao,
    novoGatilhoValor,
    novoGatilhoStory,
    onErroEdicao,
    onSuccess,
    podeGerenciarGatilhos,
  ]);

  const removerGatilhoFluxo = useCallback(
    async (
      gatilhoId: string,
      fluxoAlvoEdicao: Fluxo | null
    ) => {
      if (!podeGerenciarGatilhos) {
        onErroEdicao("Você não tem permissão para gerenciar gatilhos.");
        return;
      }

      if (!fluxoAlvoEdicao) return;

      try {
        onErroEdicao("");

        const res = await fetch(
          `/api/automacoes/${fluxoAlvoEdicao.id}/gatilhos`,
          {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              id: gatilhoId,
            }),
          }
        );

        const json = await res.json();

        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Erro ao remover gatilho.");
        }

        onSuccess("Gatilho removido com sucesso.");
        await carregarGatilhosFluxo(fluxoAlvoEdicao.id);
      } catch (error: unknown) {
        onErroEdicao(
          error instanceof Error ? error.message : "Erro ao remover gatilho."
        );
      }
    },
    [
      carregarGatilhosFluxo,
      onErroEdicao,
      onSuccess,
      podeGerenciarGatilhos,
    ]
  );

  const alternarGatilhoFluxo = useCallback(
    async (
      gatilho: GatilhoFluxo,
      fluxoAlvoEdicao: Fluxo | null
    ) => {
      if (!podeGerenciarGatilhos) {
        onErroEdicao("Você não tem permissão para gerenciar gatilhos.");
        return;
      }

      if (!fluxoAlvoEdicao) return;

      try {
        onErroEdicao("");

        const res = await fetch(
          `/api/automacoes/${fluxoAlvoEdicao.id}/gatilhos`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              id: gatilho.id,
              ativo: !gatilho.ativo,
            }),
          }
        );

        const json = await res.json();

        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Erro ao atualizar gatilho.");
        }

        await carregarGatilhosFluxo(fluxoAlvoEdicao.id);
      } catch (error: unknown) {
        onErroEdicao(
          error instanceof Error ? error.message : "Erro ao atualizar gatilho."
        );
      }
    },
    [
      carregarGatilhosFluxo,
      onErroEdicao,
      podeGerenciarGatilhos,
    ]
  );

  const adicionarGatilhoNovoFluxo = useCallback(() => {
    const valor = novoGatilhoValor.trim().toLowerCase();
    const [integracaoStoryId,storyId]=novoGatilhoStory?novoGatilhoStory.split("|",2):["",""];
    if (!valor && !storyId) {
      onErroCriacao("Informe uma palavra-chave ou selecione um Story.");
      return;
    }
    const jaExiste = gatilhosNovoFluxo.some((gatilho) =>
      gatilho.valor === valor &&
      String(gatilho.instagram_story_id || "") === storyId &&
      String(gatilho.instagram_integracao_id || "") === integracaoStoryId
    );

    if (jaExiste) {
      onErroCriacao("Essa palavra-chave já foi adicionada.");
      return;
    }

    onErroCriacao("");
    setGatilhosNovoFluxo((atuais) => [
      ...atuais,
      {
        valor,
        condicao: novoGatilhoCondicao,
        instagram_story_id:storyId||null,
        instagram_integracao_id:integracaoStoryId||null,
        ativo: true,
      },
    ]);

    setNovoGatilhoValor("");
    setNovoGatilhoCondicao("contem");
    setNovoGatilhoStory("");
  }, [
    gatilhosNovoFluxo,
    novoGatilhoCondicao,
    novoGatilhoValor,
    novoGatilhoStory,
    onErroCriacao,
  ]);

  const atualizarStoryGatilhoFluxo = useCallback(async (
    gatilho:GatilhoFluxo,escolha:string,fluxo:Fluxo|null,
  )=>{
    if(!podeGerenciarGatilhos||!fluxo)return;
    const [integracaoId,storyId]=escolha?escolha.split("|",2):["",""];
    try{
      onErroEdicao("");
      const res=await fetch("/api/automacoes/"+fluxo.id+"/gatilhos",{
        method:"PATCH",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({id:gatilho.id,instagram_integracao_id:integracaoId||null,
          instagram_story_id:storyId||null}),
      });
      const data=await res.json();
      if(!res.ok||!data.ok)throw new Error(data.error||"Falha ao atualizar o gatilho.");
      await carregarGatilhosFluxo(fluxo.id);
      onSuccess("Contexto do gatilho atualizado.");
    }catch(error){
      onErroEdicao(error instanceof Error?error.message:"Falha ao atualizar o gatilho.");
    }
  },[podeGerenciarGatilhos,carregarGatilhosFluxo,onErroEdicao,onSuccess]);

  return {
    gatilhosFluxo,
    setGatilhosFluxo,
    novoGatilhoValor,
    setNovoGatilhoValor,
    novoGatilhoCondicao,
    setNovoGatilhoCondicao,
    novoGatilhoStory,
    setNovoGatilhoStory,
    gatilhosNovoFluxo,
    setGatilhosNovoFluxo,
    carregarGatilhosFluxo,
    criarGatilhoFluxo,
    removerGatilhoFluxo,
    alternarGatilhoFluxo,
    atualizarStoryGatilhoFluxo,
    adicionarGatilhoNovoFluxo,
  };
}
