import type { NichoCodigo } from "@/lib/nichos/config";

export type CampoCadastroTipo =
  | "texto"
  | "texto_longo"
  | "numero"
  | "data"
  | "booleano"
  | "select";

export type CampoCadastroEscopo = "pessoa" | "paciente";

export type CampoCadastro = {
  chave: string;
  nome: string;
  tipo: CampoCadastroTipo;
  escopo: CampoCadastroEscopo;
  obrigatorio?: boolean;
  opcoes?: string[];
};

const CAMPOS_NICHO: Record<NichoCodigo, CampoCadastro[]> = {
  comercio: [
    {
      chave: "profissao",
      nome: "Profissão",
      tipo: "texto",
      escopo: "pessoa",
    },
    {
      chave: "como_conheceu",
      nome: "Como conheceu a empresa?",
      tipo: "texto",
      escopo: "pessoa",
    },
  ],
  imobiliaria: [
    {
      chave: "profissao",
      nome: "Profissão",
      tipo: "texto",
      escopo: "pessoa",
    },
    {
      chave: "estado_civil",
      nome: "Estado civil",
      tipo: "select",
      escopo: "pessoa",
      opcoes: ["Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)"],
    },
    {
      chave: "renda_mensal",
      nome: "Renda mensal",
      tipo: "numero",
      escopo: "pessoa",
    },
  ],
  medicina: [
    {
      chave: "preferencia_atendimento",
      nome: "Preferência de atendimento",
      tipo: "texto",
      escopo: "paciente",
    },
  ],
  odontologia: [
    {
      chave: "preferencia_atendimento",
      nome: "Preferência de atendimento",
      tipo: "texto",
      escopo: "paciente",
    },
  ],
  podologia: [
    {
      chave: "preferencia_atendimento",
      nome: "Preferência de atendimento",
      tipo: "texto",
      escopo: "paciente",
    },
  ],
  seguro_veicular: [
    { chave: "uso_veiculo", nome: "Uso do veículo", tipo: "select", escopo: "pessoa", opcoes: ["Particular", "Aplicativo ou táxi", "Comercial", "Outro"] },
  ],
  // O cadastro padrão já contém nome, CPF/CNPJ, contatos e endereço.
  // Campos de contratos e planos SGP serão definidos após validação do esquema ERP.
  provedor_internet: [
    {"chave":"rg","nome":"RG","tipo":"texto","escopo":"pessoa"},
    {"chave":"rg_emissor","nome":"Órgão emissor do RG","tipo":"texto","escopo":"pessoa"},
    {"chave":"rg_data_expedicao","nome":"Data de expedição do RG","tipo":"data","escopo":"pessoa"},
    {"chave":"nome_pai","nome":"Nome do pai","tipo":"texto","escopo":"pessoa"},
    {"chave":"nome_mae","nome":"Nome da mãe","tipo":"texto","escopo":"pessoa"},
    {"chave":"nacionalidade","nome":"Nacionalidade","tipo":"texto","escopo":"pessoa"},
    {"chave":"naturalidade","nome":"Naturalidade","tipo":"texto","escopo":"pessoa"},
    {"chave":"estado_civil","nome":"Estado civil","tipo":"texto","escopo":"pessoa"},
    {"chave":"sexo","nome":"Sexo","tipo":"texto","escopo":"pessoa"},
    {"chave":"profissao","nome":"Profissão","tipo":"texto","escopo":"pessoa"},
    {"chave":"inscricao_estadual","nome":"Inscrição estadual","tipo":"texto","escopo":"pessoa"},
    {"chave":"contribuinte_icms","nome":"Contribuinte ICMS","tipo":"texto","escopo":"pessoa"},
    {"chave":"pais","nome":"País","tipo":"texto","escopo":"pessoa"},
    {"chave":"ponto_referencia","nome":"Ponto de referência","tipo":"texto","escopo":"pessoa"},
    {"chave":"condominio","nome":"Condomínio","tipo":"texto","escopo":"pessoa"},
    {"chave":"latitude_longitude","nome":"Latitude/Longitude","tipo":"texto","escopo":"pessoa"},
    {"chave":"codigo_municipio_ibge","nome":"Código do município (IBGE)","tipo":"texto","escopo":"pessoa"},
  ],
  outro: [
    {
      chave: "profissao",
      nome: "Profissão",
      tipo: "texto",
      escopo: "pessoa",
    },
    {
      chave: "como_conheceu",
      nome: "Como conheceu a empresa?",
      tipo: "texto",
      escopo: "pessoa",
    },
  ],
};

export function getCamposPadraoNicho(
  nichoCodigo: NichoCodigo
): CampoCadastro[] {
  return CAMPOS_NICHO[nichoCodigo] ?? [];
}
