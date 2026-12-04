import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { can } from "@/lib/permissoes/frontend";
import {
  carregarConexaoClientes,
  importarClientes,
  listarConexoesClientes,
  listarPaginaClientes,
} from "@/lib/integracoes/clientes-externos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = getSupabaseAdmin();

async function autorizacao(escrita = false) {
  const ctx = await getUsuarioContexto();
  if (!ctx.ok) throw new Error("Acesso não autenticado.");
  if (!ctx.usuario.empresa_id) throw new Error("Usuário sem empresa vinculada.");
  const permissoes = ctx.usuario.permissoes;
  if (!can(permissoes, "pessoas.visualizar") ||
      (escrita && !can(permissoes, "pessoas.criar") && !can(permissoes, "pessoas.editar"))) {
    throw new Error("Usuário sem permissão para consultar ou sincronizar clientes.");
  }
  return { empresaId: ctx.usuario.empresa_id, usuario: ctx.usuario };
}
function erroResposta(error: unknown, status = 400) {
  const mensagem = error instanceof Error ? error.message : "Falha na integração de clientes.";
  // As mensagens lançadas pelo adaptador não contêm resposta JSON bruta de assinantes.
  return NextResponse.json({ ok: false, error: mensagem }, { status });
}
function idIntegracao(valor: unknown) { return String(valor || "").trim(); }

export async function GET() {
  try {
    const { empresaId } = await autorizacao();
    const conexoes = await listarConexoesClientes(empresaId);
    if (!conexoes.length) return NextResponse.json({ ok: true, conexoes: [], rotinas: [], execucoes: [] });
    const ids = conexoes.map((conexao) => conexao.id);
    const [rotinas, execucoes] = await Promise.all([
      supabase.from("integracao_clientes_rotinas")
        .select("id,integracao_id,nome,frequencia,horario_local,dia_semana,ativo,ultimo_agendamento_local,ultima_execucao_em")
        .eq("empresa_id", empresaId).in("integracao_id", ids).order("criado_em", { ascending: false }),
      supabase.from("integracao_clientes_execucoes")
        .select("id,integracao_id,rotina_id,status,origem,offset_atual,total_previsto,total_recebidos,total_criados,total_atualizados,total_ignorados,erro,iniciado_em,encerrado_em")
        .eq("empresa_id", empresaId).in("integracao_id", ids).order("iniciado_em", { ascending: false }).limit(20),
    ]);
    if (rotinas.error || execucoes.error) throw (rotinas.error || execucoes.error);
    return NextResponse.json({
      ok: true, conexoes, rotinas: rotinas.data || [], execucoes: execucoes.data || [],
    });
  } catch (error) {
    return erroResposta(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const acao = String(body?.acao || "");
    const escrita = acao !== "diagnostico";
    const { empresaId } = await autorizacao(escrita);
    const integracaoId = idIntegracao(body?.integracao_id);
    if (!integracaoId) throw new Error("Selecione uma integração.");
    const conexao = await carregarConexaoClientes(empresaId, integracaoId);

    if (acao === "diagnostico") {
      const primeira = await listarPaginaClientes(conexao, { limite: 5 });
      // Sempre sondar a página seguinte, inclusive quando o SGP retorna menos
      // registros que o limite solicitado, para não aceitar uma lista truncada.
      const segunda = primeira.recebidos
        ? await listarPaginaClientes(conexao, { offset: primeira.recebidos, limite: 5 })
        : null;
      const idsPrimeira = new Set(primeira.clientes.map((cliente) => cliente.id));
      const segundaSemRepeticao = Boolean(
        segunda && segunda.clientes.length === segunda.recebidos &&
        segunda.clientes.every((cliente) => !idsPrimeira.has(cliente.id)),
      );
      const paginacaoConfirmada = Boolean(
        segunda &&
        (segunda.recebidos === 0
          ? primeira.total === null || primeira.total <= primeira.recebidos
          : segundaSemRepeticao),
      );
      const valido = primeira.recebidos > 0 &&
        primeira.clientes.length === primeira.recebidos &&
        paginacaoConfirmada;
      const metadados = {
        campos: primeira.chaves,
        campos_contato: primeira.chavesContatos,
        total_informado: primeira.total,
        amostra: primeira.recebidos,
        clientes_mapeados: primeira.clientes.length,
        paginacao_confirmada: paginacaoConfirmada,
        formato: primeira.origem,
        consultado_em: new Date().toISOString(),
      };
      const { error } = await supabase.from("integracoes_api_externas")
        .update({
          clientes_mapeamento_json: metadados,
          clientes_listagem_validada_em: valido ? new Date().toISOString() : null,
        })
        .eq("empresa_id", empresaId).eq("id", integracaoId);
      if (error) throw error;
      return NextResponse.json({
        ok: true, validado: valido, ...metadados,
        mensagem: valido
          ? "Listagem paginada disponível. A sincronização pode ser configurada."
          : "A resposta foi recebida, mas não confirmou registros válidos e paginação. Não habilitamos importação geral.",
      });
    }

    if (acao === "buscar") {
      const consulta = String(body?.consulta || "").trim();
      if (consulta.length < 3 || consulta.length > 120) {
        throw new Error("Informe pelo menos 3 caracteres do nome ou CPF/CNPJ.");
      }
      const doc = consulta.replace(/\D/g, "");
      const porDocumento = [11, 14].includes(doc.length);
      const pagina = await listarPaginaClientes(conexao, {
        limite: 20,
        ...(porDocumento ? { cpfcnpj: doc } : { nome: consulta }),
      });
      // Algumas instalações ignoram filtros opcionais de listagem.
      // Nunca importar registros que não correspondam à pesquisa do usuário.
      const normalizar = (valor: string) => valor.normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
      const nomePesquisa = normalizar(consulta);
      const correspondentes = pagina.clientes.filter((cliente) =>
        porDocumento
          ? cliente.documento === doc
          : normalizar(cliente.nome).includes(nomePesquisa),
      );
      const importacao = await importarClientes(empresaId, integracaoId, correspondentes);
      return NextResponse.json({
        ok: true,
        encontrados: correspondentes.length,
        cadastrados: importacao.criados,
        atualizados: importacao.atualizados,
        ignorados: importacao.ignorados,
        consulta: porDocumento ? "documento" : "nome",
        // IDs de cadastros locais, nunca retornos brutos do SGP.
        pessoa_ids: importacao.pessoaIds,
      });
    }

    if (acao === "iniciar_sincronizacao") {
      if (!conexao.clientes_listagem_validada_em ||
        conexao.clientes_mapeamento_json?.paginacao_confirmada !== true) {
        throw new Error("Valide primeiro a listagem de clientes do SGP antes de importar a base completa.");
      }
      const insert = await supabase.from("integracao_clientes_execucoes")
        .insert({ empresa_id: empresaId, integracao_id: integracaoId, origem: "manual", status: "pendente" })
        .select("id").single();
      if (insert.error) {
        if (insert.error.code === "23505") throw new Error("Esta integração já possui uma sincronização em andamento.");
        throw insert.error;
      }
      return NextResponse.json({ ok: true, execucao_id: insert.data.id, mensagem: "Sincronização enfileirada para execução." });
    }

    if (acao === "salvar_rotina") {
      const nome = String(body?.nome || "Atualização de clientes").trim().slice(0, 100);
      const horario = String(body?.horario_local || "07:00").trim();
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(horario)) throw new Error("Horário inválido.");
      const frequencia = body?.frequencia === "semanal" ? "semanal" : "diaria";
      const diaSemana = frequencia === "semanal" ? Number(body?.dia_semana ?? 1) : null;
      if (diaSemana !== null && (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6)) {
        throw new Error("Dia da semana inválido.");
      }
      const ativo = body?.ativo === true;
      if (ativo && (!conexao.clientes_listagem_validada_em ||
        conexao.clientes_mapeamento_json?.paginacao_confirmada !== true)) {
        throw new Error("Valide a listagem paginada antes de ativar a rotina.");
      }
      const dados = {
        empresa_id: empresaId, integracao_id: integracaoId,
        nome: nome || "Atualização de clientes",
        frequencia, horario_local: horario,
        dia_semana: diaSemana,
        ativo, atualizado_em: new Date().toISOString(),
      };
      const id = String(body?.id || "").trim();
      const query = id
        ? supabase.from("integracao_clientes_rotinas").update(dados)
          .eq("id", id).eq("empresa_id", empresaId).eq("integracao_id", integracaoId)
        : supabase.from("integracao_clientes_rotinas").insert(dados);
      const { data, error } = await query.select("id").single();
      if (error) throw error;
      return NextResponse.json({ ok: true, id: data.id });
    }

    if (acao === "excluir_rotina") {
      const id = String(body?.id || "").trim();
      const { error } = await supabase.from("integracao_clientes_rotinas")
        .delete().eq("id", id).eq("empresa_id", empresaId).eq("integracao_id", integracaoId);
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    throw new Error("Operação de integração não reconhecida.");
  } catch (error) {
    return erroResposta(error);
  }
}
