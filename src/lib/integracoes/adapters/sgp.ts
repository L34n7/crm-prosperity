import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { ConexaoSistemaMapeado } from "./crm-prosperity";

const supabase = getSupabaseAdmin();

export async function buscarRegistroSgp(params: {
  conexao: ConexaoSistemaMapeado;
  recurso: string;
  entidadeId: string;
}) {
  if (params.recurso !== "titulos") {
    throw new Error(`O recurso SGP ${params.recurso} não possui consulta de evento implementada.`);
  }
  const { data, error } = await supabase
    .from("integracao_clientes_titulos")
    .select("titulo_externo_id,dados,presente_na_consulta,cliente_vinculo_id,integracao_clientes_vinculos!inner(cliente_externo_id,pessoa_id,pessoas!inner(nome,cpf_cnpj),integracoes_api_externas!inner(id))")
    .eq("empresa_id", params.conexao.empresa_id)
    .eq("integracao_id", params.conexao.id)
    .eq("titulo_externo_id", params.entidadeId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const vinculoRaw = data.integracao_clientes_vinculos;
  const vinculo = (Array.isArray(vinculoRaw) ? vinculoRaw[0] : vinculoRaw) as any;
  const pessoaRaw = vinculo?.pessoas;
  const pessoa = Array.isArray(pessoaRaw) ? pessoaRaw[0] : pessoaRaw;
  const { data: contato } = vinculo?.pessoa_id
    ? await supabase.from("contatos").select("telefone").eq("empresa_id", params.conexao.empresa_id)
        .eq("pessoa_id", vinculo.pessoa_id).not("telefone", "is", null).limit(1).maybeSingle()
    : { data: null };

  return {
    id: data.titulo_externo_id,
    ...(data.dados || {}),
    cliente_id: vinculo?.cliente_externo_id || "",
    cliente_nome: pessoa?.nome || "",
    cliente_documento: pessoa?.cpf_cnpj || "",
    telefone: contato?.telefone || "",
    presente_na_consulta: data.presente_na_consulta,
  };
}
