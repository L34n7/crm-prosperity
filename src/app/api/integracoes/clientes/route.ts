import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { can } from "@/lib/permissoes/frontend";
import {
  carregarConexaoClientes,
  buscarClientesIntegracao,
  atualizarClienteVinculado,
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
    return NextResponse.json({ ok: true, conexoes });
  } catch (error) {
    return erroResposta(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const acao = String(body?.acao || "");
    const { empresaId, usuario } = await autorizacao(acao !== "diagnostico");
    if (acao === "diagnostico" && !can(usuario.permissoes, "automacoes_api.gerenciar")) {
      throw new Error("Sem permissão para validar integrações nas automações.");
    }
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
      const { error } = await supabase.from("integracoes_api_externas").update({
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

    if (acao === "atualizar_vinculado") {
      if (!can(usuario.permissoes,"pessoas.editar")) throw new Error("Sem permissão para atualizar o cadastro.");
      const pessoaId=String(body.pessoa_id || "").trim();
      const {data:pessoa,error:erroPessoa}=await supabase.from("pessoas")
        .select("id,cpf_cnpj,status").eq("empresa_id",empresaId).eq("id",pessoaId).maybeSingle();
      if (erroPessoa || !pessoa || pessoa.status==="arquivado") throw new Error("Cadastro indisponível para sincronização.");
      const {data:vinculo,error:erroVinculo}=await supabase.from("integracao_clientes_vinculos")
        .select("cliente_externo_id").eq("empresa_id",empresaId).eq("integracao_id",integracaoId)
        .eq("pessoa_id",pessoaId).maybeSingle();
      if (erroVinculo || !vinculo) throw new Error("Vínculo externo não encontrado ou ambíguo.");
      const cliente=await atualizarClienteVinculado(conexao,vinculo.cliente_externo_id,pessoa.cpf_cnpj || "");
      const resultado=await importarClientes(empresaId,integracaoId,[cliente]);
      if (!resultado.pessoaIds.includes(pessoaId) || resultado.ignorados) throw new Error("O ERP respondeu, mas o cadastro não foi atualizado.");
      return NextResponse.json({ok:true});
    }

    if (acao === "buscar") {
      const consulta = String(body?.consulta || "").trim();
      if (consulta.length < 3 || consulta.length > 120) {
        throw new Error("Informe pelo menos 3 caracteres do nome ou CPF/CNPJ.");
      }
      const doc = consulta.replace(/\D/g, "");
      const porDocumento = [11, 14].includes(doc.length);
      const correspondentes = await buscarClientesIntegracao(conexao, consulta);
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

    throw new Error("Operação de integração não reconhecida.");
  } catch (error) {
    return erroResposta(error);
  }
}
