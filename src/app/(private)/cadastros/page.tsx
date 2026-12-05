"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
  CalendarDays,
  CreditCard,
  Database,
  Filter,
  Mail,
  MapPin,
  Eye,
  Phone,
  Plus,
  Search,
  X,
} from "lucide-react";
import Header from "@/components/Header";
import FeedbackToast from "@/components/FeedbackToast";
import { useHeaderUser } from "@/components/header-user-context";
import PessoaCadastroModal, {
  type CampoCadastroPessoa,
  type PessoaCadastro,
} from "@/components/cadastros/PessoaCadastroModal";
import { formatarTelefoneExibicao } from "@/lib/contatos/normalizar-telefone";
import type { NichoCodigo } from "@/lib/nichos/config";
import styles from "./cadastros.module.css";

type NichoContexto = {
  codigo: NichoCodigo;
  nome: string;
  grupo: "comercial" | "saude";
  cadastroSingular: "Cliente" | "Paciente";
  cadastroPlural: "Clientes" | "Pacientes";
  modulos: string[];
};

type Campo = CampoCadastroPessoa;
type Pessoa = PessoaCadastro & {
  integracao_clientes_vinculos?: Array<{
    integracao_id: string;
    atualizado_em?: string | null;
    status_externo: string | null;
    plano_nome: string | null;
    contrato_referencia: string | null;
    integracao_clientes_contratos?: Array<{
      contrato_externo_id: string;
      plano_nome: string | null;
      status_externo: string | null;
    }>;
  }>;
};

function formatarDocumento(value: string): string {
  const raw = value.trim();
  const digits = raw.replace(/\D/g, "");
  if (![11, 14].includes(digits.length) ||
      [...raw].some((char) => !"0123456789.-/ ".includes(char))) return value;
  if (digits.length === 11) {
    return digits.slice(0, 3) + "." + digits.slice(3, 6) + "." +
      digits.slice(6, 9) + "-" + digits.slice(9);
  }
  return digits.slice(0, 2) + "." + digits.slice(2, 5) + "." +
    digits.slice(5, 8) + "/" + digits.slice(8, 12) + "-" + digits.slice(12);
}
function formatarDataNascimento(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? match[3] + "/" + match[2] + "/" + match[1] : value;
}

function getIniciais(nome: string) {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "PS";
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return `${partes[0][0]}${partes[1][0]}`.toUpperCase();
}

export default function CadastrosPage() {
  const { permissoes } = useHeaderUser();
  const [pessoas, setPessoas] = useState<Pessoa[]>([]);
  const [pessoasArquivadas, setPessoasArquivadas] = useState<Pessoa[]>([]);
  const [nicho, setNicho] = useState<NichoContexto | null>(null);
  const [camposPadrao, setCamposPadrao] = useState<Campo[]>([]);
  const [camposPersonalizados, setCamposPersonalizados] = useState<Campo[]>([]);
  const [pagina, setPagina] = useState(1);
  const [totalPaginas, setTotalPaginas] = useState(1);
  const [total, setTotal] = useState(0);
  const [paginaArquivados, setPaginaArquivados] = useState(1);
  const [totalPaginasArquivados, setTotalPaginasArquivados] = useState(1);
  const [totalArquivados, setTotalArquivados] = useState(0);
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [integracoesClientes, setIntegracoesClientes] = useState<Array<{ id: string; nome: string; padrao?: boolean }>>([]);
  const [consultarIntegracao, setConsultarIntegracao] = useState(false);
  const [integracaoSelecionada, setIntegracaoSelecionada] = useState("");
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const [revisaoBusca, setRevisaoBusca] = useState(0);
  const [consultandoErp, setConsultandoErp] = useState(false);
  const [tipoPessoaFiltro, setTipoPessoaFiltro] = useState("todos");
  const [statusErpFiltro, setStatusErpFiltro] = useState("");
  const [planoFiltro, setPlanoFiltro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [mensagem, setMensagem] = useState("");
  const [modalCadastro, setModalCadastro] = useState(false);
  const [sincronizandoFicha,setSincronizandoFicha] = useState(false);
  const [avisoSincronizacao,setAvisoSincronizacao] = useState("");
  const fichaGeracao = useRef(0);
  const [pessoaEditando, setPessoaEditando] = useState<Pessoa | null>(null);
  const [modalCampos, setModalCampos] = useState(false);
  const [campoNome, setCampoNome] = useState("");
  const [campoTipo, setCampoTipo] = useState<Campo["tipo"]>("texto");
  const [campoEscopo, setCampoEscopo] =
    useState<Campo["escopo"]>("pessoa");
  const [campoObrigatorio, setCampoObrigatorio] = useState(false);
  const [campoOpcoes, setCampoOpcoes] = useState("");
  const [salvandoCampo, setSalvandoCampo] = useState(false);
  const [pessoaParaArquivar, setPessoaParaArquivar] =
    useState<Pessoa | null>(null);
  const [arquivando, setArquivando] = useState(false);
  const [desarquivandoId, setDesarquivandoId] = useState<string | null>(null);

  const podeCriar = permissoes.includes("pessoas.criar");
  const podeEditar = permissoes.includes("pessoas.editar");
  const podeArquivar = permissoes.includes("pessoas.arquivar");
  const podePersonalizar = permissoes.includes(
    "pessoas.campos_personalizados"
  );
  const ehSaude = nicho?.grupo === "saude";
  const tituloPlural = nicho?.cadastroPlural ?? "Cadastros";
  const tituloSingular = nicho?.cadastroSingular ?? "Cadastro";
  const filtrosAtivos = Number(tipoPessoaFiltro !== "todos") +
    (nicho?.codigo === "provedor_internet"
      ? Number(Boolean(statusErpFiltro.trim())) + Number(Boolean(planoFiltro.trim()))
      : 0);
  const integracaoAtiva = integracoesClientes.find((item) => item.id === integracaoSelecionada)
    || integracoesClientes[0];

  const carregar = useCallback(async (
    paginaAtivos = pagina,
    paginaDosArquivados = paginaArquivados
  ) => {
    setCarregando(true);
    setErro("");

    try {
      const paramsAtivos = new URLSearchParams({
        pagina: String(paginaAtivos),
        limite: "25",
      });
      const paramsArquivados = new URLSearchParams({
        pagina: String(paginaDosArquivados),
        limite: "25",
        status: "arquivados",
      });
      const pessoaIdSolicitada = new URLSearchParams(
        window.location.search
      ).get("pessoa_id");
      const contatoIdSolicitado = new URLSearchParams(
        window.location.search
      ).get("contato_id");

      if (pessoaIdSolicitada) {
        paramsAtivos.set("pessoa_id", pessoaIdSolicitada);
        paramsArquivados.set("pessoa_id", pessoaIdSolicitada);
      }
      if (contatoIdSolicitado) {
        paramsAtivos.set("contato_id", contatoIdSolicitado);
        paramsArquivados.set("contato_id", contatoIdSolicitado);
      }

      if (buscaAplicada) {
        paramsAtivos.set("busca", buscaAplicada);
        paramsArquivados.set("busca", buscaAplicada);
      }
      if (tipoPessoaFiltro !== "todos") {
        paramsAtivos.set("tipo_pessoa", tipoPessoaFiltro);
        paramsArquivados.set("tipo_pessoa", tipoPessoaFiltro);
      }
      if (nicho?.codigo === "provedor_internet") {
        if (statusErpFiltro.trim()) paramsAtivos.set("status_cliente", statusErpFiltro.trim());
        if (planoFiltro.trim()) paramsAtivos.set("plano_erp", planoFiltro.trim());
      }

      const [responseAtivos, responseArquivados] = await Promise.all([
        fetch(`/api/pessoas?${paramsAtivos}`, { cache: "no-store" }),
        fetch(`/api/pessoas?${paramsArquivados}`, { cache: "no-store" }),
      ]);
      const [dataAtivos, dataArquivados] = await Promise.all([
        responseAtivos.json(),
        responseArquivados.json(),
      ]);

      if (!responseAtivos.ok) {
        throw new Error(
          dataAtivos?.error || "Erro ao carregar cadastros."
        );
      }

      if (!responseArquivados.ok) {
        throw new Error(
          dataArquivados?.error || "Erro ao carregar cadastros arquivados."
        );
      }

      setPessoas(dataAtivos.pessoas ?? []);
      setPessoasArquivadas(dataArquivados.pessoas ?? []);
      setNicho(dataAtivos.contexto?.nicho ?? null);
      setCamposPadrao(dataAtivos.campos_padrao ?? []);
      setCamposPersonalizados(dataAtivos.campos_personalizados ?? []);
      setTotal(dataAtivos.paginacao?.total ?? 0);
      setTotalPaginas(dataAtivos.paginacao?.total_paginas ?? 1);
      setTotalArquivados(dataArquivados.paginacao?.total ?? 0);
      setTotalPaginasArquivados(
        dataArquivados.paginacao?.total_paginas ?? 1
      );
    } catch (error) {
      setErro(
        error instanceof Error ? error.message : "Erro ao carregar cadastros."
      );
    } finally {
      setCarregando(false);
    }
  }, [buscaAplicada, pagina, paginaArquivados, tipoPessoaFiltro, statusErpFiltro, planoFiltro, nicho?.codigo, revisaoBusca]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    let vigente = true;
    void fetch("/api/integracoes/clientes", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => {
        if (vigente && data.ok && Array.isArray(data.conexoes)) {
          setIntegracoesClientes(data.conexoes);
          setIntegracaoSelecionada((atual) =>
            data.conexoes.some((item: { id: string }) => item.id === atual)
              ? atual : (data.conexoes.find((item: { padrao?: boolean }) => item.padrao)?.id || data.conexoes[0]?.id || "")
          );
        }
      })
      .catch(() => {});
    return () => { vigente = false; };
  }, []);

  async function executarBusca() {
    setErro("");
    const consulta = busca.trim();
    if (consultarIntegracao && integracaoAtiva) {
      if (!podeCriar && !podeEditar) {
        setErro("Seu perfil não tem permissão para importar ou atualizar clientes.");
        return;
      }
      if (consulta.length < 3) {
        setErro("Informe ao menos 3 caracteres do nome ou CPF/CNPJ para consultar o ERP.");
        return;
      }
      setConsultandoErp(true);
      try {
        const response = await fetch("/api/integracoes/clientes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            acao: "buscar", integracao_id: integracaoAtiva.id, consulta,
          }),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "Não foi possível consultar o ERP.");
        setMensagem(`Consulta concluída: ${data.encontrados} encontrados, ${data.cadastrados} cadastrados, ${data.atualizados} atualizados e ${data.ignorados} ignorados.`);
      } catch (error) {
        setErro(error instanceof Error ? error.message : "Erro ao consultar integração.");
        setConsultandoErp(false);
        return;
      }
      setConsultandoErp(false);
    }
    setPagina(1);
    setPaginaArquivados(1);
    setBuscaAplicada(consulta);
    // Recarrega os dados mesmo quando a busca externa atualiza uma pesquisa repetida.
    setRevisaoBusca((atual) => atual + 1);
  }

  function limparFiltros() {
    setTipoPessoaFiltro("todos");
    setStatusErpFiltro("");
    setPlanoFiltro("");
    setPagina(1);
    setPaginaArquivados(1);
  }

  function abrirNovo() {
    fichaGeracao.current++;
    setSincronizandoFicha(false);
    setAvisoSincronizacao("");
    setPessoaEditando(null);
    setErro("");
    setModalCadastro(true);
  }

  async function abrirCadastro(pessoa: Pessoa) {
    const geracao=++fichaGeracao.current;
    setPessoaEditando(pessoa);
    setErro("");
    setAvisoSincronizacao("");
    setModalCadastro(true);
    const vinculos=pessoa.integracao_clientes_vinculos || [];
    const vinculo=vinculos.find(v=>integracoesClientes.some(i=>i.id===v.integracao_id)) || vinculos[0];
    const deveSincronizar=Boolean(vinculo && podeEditar && pessoa.status!=="arquivado");
    setSincronizandoFicha(deveSincronizar);
    if (!vinculo || !deveSincronizar) return;
    try {
      const resposta=await fetch("/api/integracoes/clientes",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({acao:"atualizar_vinculado",integracao_id:vinculo.integracao_id,pessoa_id:pessoa.id}),
      });
      const resultado=await resposta.json();
      if (!resposta.ok || !resultado.ok) throw new Error("Não foi possível sincronizar com o ERP.");
      const res=await fetch("/api/pessoas/"+pessoa.id,{cache:"no-store"});
      const data=await res.json();
      if (!res.ok || !data.ok || !data.pessoa) throw new Error("Cadastro atualizado, mas não foi possível recarregar a ficha.");
      if (fichaGeracao.current!==geracao) return;
      const atualizado=data.pessoa as Pessoa;
      setPessoaEditando(atualizado);
      setPessoas(atuais=>atuais.map(p=>p.id===atualizado.id?atualizado:p));
    } catch(error) {
      if (fichaGeracao.current===geracao) setAvisoSincronizacao((error instanceof Error?error.message:"Falha na sincronização.")+" Exibindo os dados armazenados.");
    } finally {
      if (fichaGeracao.current===geracao) setSincronizandoFicha(false);
    }
  }

  function solicitarArquivamento(pessoa: Pessoa) {
    setErro("");
    setPessoaParaArquivar(pessoa);
  }

  async function arquivarPessoa() {
    if (!pessoaParaArquivar) return;

    setArquivando(true);
    setErro("");

    try {
      const response = await fetch(`/api/pessoas/${pessoaParaArquivar.id}`, {
        method: "DELETE",
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "Erro ao arquivar cadastro.");
      }

      setMensagem(data.message || "Cadastro arquivado.");
      setPessoaParaArquivar(null);
      setPagina(1);
      setPaginaArquivados(1);
      await carregar(1, 1);
    } catch (error) {
      setErro(
        error instanceof Error ? error.message : "Erro ao arquivar cadastro."
      );
    } finally {
      setArquivando(false);
    }
  }

  async function desarquivarPessoa(pessoa: Pessoa) {
    setDesarquivandoId(pessoa.id);
    setErro("");

    try {
      const response = await fetch(`/api/pessoas/${pessoa.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao: "desarquivar" }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "Erro ao desarquivar cadastro.");
      }

      setMensagem(data.message || "Cadastro desarquivado.");
      setPagina(1);
      setPaginaArquivados(1);
      await carregar(1, 1);
    } catch (error) {
      setErro(
        error instanceof Error
          ? error.message
          : "Erro ao desarquivar cadastro."
      );
    } finally {
      setDesarquivandoId(null);
    }
  }

  async function criarCampo() {
    if (!campoNome.trim()) {
      setErro("Informe o nome do campo.");
      return;
    }

    setSalvandoCampo(true);
    setErro("");

    try {
      const response = await fetch("/api/campos-personalizados", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome: campoNome,
          tipo: campoTipo,
          escopo: campoEscopo,
          obrigatorio: campoObrigatorio,
          opcoes: campoOpcoes.split("\n"),
          ordem: camposPersonalizados.length + 1,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "Erro ao criar campo.");
      }

      setCampoNome("");
      setCampoTipo("texto");
      setCampoObrigatorio(false);
      setCampoOpcoes("");
      setMensagem(data.message || "Campo criado.");
      await carregar();
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao criar campo.");
    } finally {
      setSalvandoCampo(false);
    }
  }

  async function desativarCampo(campo: Campo) {
    if (!campo.id || !window.confirm(`Remover o campo "${campo.nome}"?`)) {
      return;
    }

    const response = await fetch(`/api/campos-personalizados/${campo.id}`, {
      method: "DELETE",
    });
    const data = await response.json();

    if (!response.ok) {
      setErro(data?.error || "Erro ao remover campo.");
      return;
    }

    setMensagem(data.message || "Campo removido.");
    await carregar();
  }

  function renderPessoaCard(pessoa: Pessoa, arquivada = false) {
    const contatos = (pessoa.contatos || []).filter((contato) => Boolean(contato.telefone));
    const endereco = [pessoa.cidade, pessoa.estado].filter(Boolean).join(" / ");
    const vinculo = (pessoa.integracao_clientes_vinculos || [])[0];
    const nomeIntegracao = integracoesClientes.find((item) =>
      item.id === vinculo?.integracao_id
    )?.nome || "ERP vinculado";
    const status = arquivada ? "Arquivado" :
      pessoa.status.charAt(0).toLocaleUpperCase("pt-BR") + pessoa.status.slice(1);
    const contratos = vinculo?.integracao_clientes_contratos || [];

    return (
      <article key={pessoa.id}
        className={[styles.personCard, arquivada && styles.archivedCard].filter(Boolean).join(" ")}
        role="button"
        tabIndex={0}
        aria-label={`Exibir cadastro de ${pessoa.nome}`}
        onClick={() => abrirCadastro(pessoa)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            abrirCadastro(pessoa);
          }
        }}>
        <div className={styles.personCardTop}>
          <div className={styles.avatar} aria-hidden="true">{getIniciais(pessoa.nome)}</div>
          <div className={styles.personHeading}>
            <h3 title={pessoa.nome}>{pessoa.nome}</h3>
            <div className={styles.personBadges}>
              <span className={styles.personType}>
                {pessoa.tipo_pessoa === "juridica" ? "Pessoa jurídica" : "Pessoa física"}
              </span>
              <span className={[styles.personStatus,
                status === "Ativo" ? styles.personStatusActive : styles.personStatusInactive
              ].join(" ")}>{status}</span>
              {ehSaude && pessoa.paciente?.numero_prontuario ? (
                <span className={styles.recordBadge}>
                  Prontuário {pessoa.paciente.numero_prontuario}
                </span>
              ) : null}
            </div>
          </div>
          <div className={styles.personActions}>
            {arquivada ? (
              podeArquivar ? (
                <button type="button" className={styles.restoreButton}
                  onClick={(event) => { event.stopPropagation(); void desarquivarPessoa(pessoa); }}
                  disabled={desarquivandoId === pessoa.id}>
                  <ArchiveRestore size={16} />
                  {desarquivandoId === pessoa.id ? "Desarquivando..." : "Restaurar"}
                </button>
              ) : null
            ) : (
              <>
                <button type="button" title="Exibir cadastro" aria-label={"Exibir " + pessoa.nome}
                  onClick={(event) => { event.stopPropagation(); abrirCadastro(pessoa); }}>
                  <Eye size={16} />
                </button>
                {podeArquivar ? (
                  <button type="button" title="Arquivar cadastro" aria-label={"Arquivar " + pessoa.nome}
                    onClick={(event) => { event.stopPropagation(); solicitarArquivamento(pessoa); }}><Archive size={16} /></button>
                ) : null}
              </>
            )}
          </div>
        </div>

        <div className={styles.personDetails}>
          <div className={styles.personDetail}>
            <CreditCard size={16} aria-hidden="true" />
            <div><small>{pessoa.tipo_pessoa === "juridica" ? "CNPJ" : "CPF"}</small>
              <strong>{pessoa.cpf_cnpj ? formatarDocumento(pessoa.cpf_cnpj) : "Não informado"}</strong></div>
          </div>
          <div className={styles.personDetail}>
            <Phone size={16} aria-hidden="true" />
            <div><small>Telefone</small>
              <strong>{contatos[0]?.telefone
                ? formatarTelefoneExibicao(contatos[0].telefone) : "Sem telefone"}</strong>
              {contatos.length > 1 ? <span className={styles.detailExtra}>
                +{contatos.length - 1} contato{contatos.length > 2 ? "s" : ""}
              </span> : null}
            </div>
          </div>
          {pessoa.email ? (
            <div className={styles.personDetail}>
              <Mail size={16} aria-hidden="true" />
              <div><small>E-mail</small><strong title={pessoa.email}>{pessoa.email}</strong></div>
            </div>
          ) : null}
          {endereco ? (
            <div className={styles.personDetail}>
              <MapPin size={16} aria-hidden="true" />
              <div><small>Localização</small><strong>{endereco}</strong></div>
            </div>
          ) : null}
          {pessoa.data_nascimento ? (
            <div className={styles.personDetail}>
              <CalendarDays size={16} aria-hidden="true" />
              <div><small>Nascimento</small>
                <strong>{formatarDataNascimento(pessoa.data_nascimento)}</strong></div>
            </div>
          ) : null}
          {vinculo?.plano_nome ? (
            <div className={styles.personDetail}>
              <Database size={16} aria-hidden="true" />
              <div><small>Plano contratado</small><strong>{vinculo.plano_nome}</strong></div>
            </div>
          ) : null}
        </div>

        {(vinculo || pessoa.interesse || (ehSaude && pessoa.paciente?.convenio)) ? (
          <div className={styles.personCardFooter}>
            {vinculo ? (
              <>
                <span className={styles.integrationChip}>
                  <Database size={14} aria-hidden="true" /> {nomeIntegracao}
                </span>
                <span className={styles.metaChip} title="Última atualização bem-sucedida do ERP">
                  {vinculo.atualizado_em ? "Sincronizado em "+new Date(vinculo.atualizado_em).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short",timeStyle:"short"}) : "Sincronização não registrada"}
                </span>
                {contratos.length > 1 ? (
                  <span className={styles.metaChip}>{contratos.length} contratos no ERP</span>
                ) : null}
                {vinculo.contrato_referencia ? (
                  <span className={styles.metaChip}>Contrato {vinculo.contrato_referencia}</span>
                ) : null}
              </>
            ) : null}
            {ehSaude && pessoa.paciente?.convenio ? (
              <span className={styles.metaChip}>Convênio: {pessoa.paciente.convenio}</span>
            ) : null}
            {pessoa.interesse ? (
              <span className={styles.metaChip}>Interesse: {pessoa.interesse}</span>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  }

  return (
    <>
      <Header
        title={tituloPlural}
        subtitle={`Cadastros da empresa adaptados ao segmento ${nicho?.nome ?? "configurado"}.`}
      />

      <main className={styles.page}>
        <section className={styles.toolbar}>
          <div className={styles.toolbarTop}>
            <div className={styles.toolbarIntro}>
              <span className={styles.eyebrow}>Central de cadastros</span>
              <h2>Encontre e gerencie seus {tituloPlural.toLowerCase()}</h2>
              <p>Pesquise por nome, documento ou e-mail e mantenha seus registros organizados.</p>
            </div>
            <div className={styles.toolbarActions}>
              {podeCriar ? (
                <button type="button" className={styles.registerButton}
                  onClick={abrirNovo} title={"Cadastrar " + tituloSingular.toLowerCase()}>
                  <Plus size={16} /> Cadastrar
                </button>
              ) : null}
            </div>
          </div>

          <div className={styles.searchControls}>
            <div className={styles.searchArea}>
              <Search className={styles.searchIcon} size={19} aria-hidden="true" />
              <input
                value={busca}
                onChange={(event) => setBusca(formatarDocumento(event.target.value))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void executarBusca();
                }}
                placeholder={"Buscar " + tituloSingular.toLowerCase() + " por nome, documento ou e-mail"}
                aria-label={"Buscar " + tituloSingular.toLowerCase()}
              />
              <button type="button" onClick={() => void executarBusca()}
                disabled={consultandoErp || carregando}>
                {consultandoErp ? "Consultando..." : "Buscar"}
              </button>
            </div>
            {integracoesClientes.length > 0 ? (
              <div className={styles.integrationInline}>
                <button type="button" role="switch"
                  className={[styles.integrationSwitch, consultarIntegracao && styles.integrationSwitchOn]
                    .filter(Boolean).join(" ")}
                  aria-checked={consultarIntegracao}
                  aria-label="Consultar integração"
                  disabled={consultandoErp || (!podeCriar && !podeEditar)}
                  title={consultarIntegracao
                    ? "Pesquisa no ERP com cadastro ou atualização automática"
                    : "Ativar pesquisa no ERP e atualizar cliente no CRM"}
                  onClick={() => setConsultarIntegracao((atual) => !atual)}>
                  <span className={styles.switchDot} aria-hidden="true">
                    {consultarIntegracao ? <Check size={11} strokeWidth={3} /> : null}
                  </span>
                  Consultar integração
                </button>
                <select className={styles.integrationSelect}
                  aria-label="Escolher integração externa"
                  value={integracaoAtiva?.id || ""}
                  disabled={!consultarIntegracao || consultandoErp}
                  onChange={(event) => setIntegracaoSelecionada(event.target.value)}>
                  {integracoesClientes.map((item) =>
                    <option key={item.id} value={item.id}>
                      {item.nome}{item.padrao ? " · Padrão" : ""}
                    </option>)}
                </select>
              </div>
            ) : null}
            <button type="button"
              className={[styles.filterToggle, (filtrosAbertos || filtrosAtivos) && styles.filterToggleActive]
                .filter(Boolean).join(" ")}
              aria-expanded={filtrosAbertos} aria-controls="filtros-cadastros"
              onClick={() => setFiltrosAbertos((atual) => !atual)}>
              <Filter size={16} /> Filtros
              {filtrosAtivos > 0 ? <span className={styles.filterCounter}>{filtrosAtivos}</span> : null}
              <ChevronDown size={15} className={filtrosAbertos ? styles.chevronOpen : ""} />
            </button>
          </div>


          {filtrosAbertos ? (
            <div className={styles.filtersPanel} id="filtros-cadastros">
              <div className={styles.filtersHeader}>
                <span>Refinar resultados</span>
                <button type="button" className={styles.clearFilters}
                  onClick={limparFiltros} disabled={filtrosAtivos === 0}>
                  Limpar filtros
                </button>
              </div>
              <div className={styles.filtersGrid}>
                <label>Tipo de pessoa
                  <select value={tipoPessoaFiltro} onChange={(event) => {
                    setPagina(1);
                    setPaginaArquivados(1);
                    setTipoPessoaFiltro(event.target.value);
                  }}>
                    <option value="todos">Todos os tipos</option>
                    <option value="fisica">Pessoa física</option>
                    <option value="juridica">Pessoa jurídica</option>
                  </select>
                </label>
                {nicho?.codigo === "provedor_internet" ? (
                  <>
                    <label>Status do cliente
                      <select value={statusErpFiltro} onChange={(event) => {
                        setPagina(1);
                        setPaginaArquivados(1);
                        setStatusErpFiltro(event.target.value);
                      }}>
                        <option value="">Todos os status</option>
                        <option value="ativo">Ativo</option>
                        <option value="inativo">Inativo</option>
                        <option value="cancelado">Cancelado</option>
                        <option value="suspenso">Suspenso</option>
                        <option value="bloqueado">Bloqueado</option>
                        <option value="pendente">Pendente</option>
                      </select>
                    </label>
                    <label>Plano de internet
                      <input value={planoFiltro} onChange={(event) => {
                        setPagina(1);
                        setPaginaArquivados(1);
                        setPlanoFiltro(event.target.value);
                      }} placeholder="Nome do plano" />
                    </label>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

        {erro && !modalCadastro && !modalCampos && !pessoaParaArquivar ? (
          <div className={styles.error}>{erro}</div>
        ) : null}

        <section className={styles.listCard}>
          <div className={styles.listHeader}>
            <div>
              <span className={styles.eyebrow}>Base cadastral</span>
              <h2>{tituloPlural}</h2>
            </div>
            <span className={styles.totalBadge}>{total} registros</span>
          </div>

          {carregando ? (
            <div className={styles.empty}>Carregando cadastros...</div>
          ) : pessoas.length === 0 ? (
            <div className={styles.empty}>
              Nenhum {tituloSingular.toLowerCase()} encontrado.
            </div>
          ) : (
            <div className={styles.list}>
              {pessoas.map((pessoa) => renderPessoaCard(pessoa))}
            </div>
          )}

          {total > 0 ? (
            <div className={styles.pagination}>
              <button
                type="button"
                disabled={pagina <= 1}
                onClick={() => setPagina((atual) => Math.max(1, atual - 1))}
              >
                <ChevronLeft size={17} />
              </button>
              <span>
                Página {pagina} de {totalPaginas}
              </span>
              <button
                type="button"
                disabled={pagina >= totalPaginas}
                onClick={() =>
                  setPagina((atual) => Math.min(totalPaginas, atual + 1))
                }
              >
                <ChevronRight size={17} />
              </button>
            </div>
          ) : null}

          {totalArquivados > 0 ? (
            <section className={styles.archivedSection}>
              <div className={styles.archivedDivider}>
                <span>Arquivados</span>
                <small>{totalArquivados} registros</small>
              </div>

              <div className={styles.list}>
                {pessoasArquivadas.map((pessoa) =>
                  renderPessoaCard(pessoa, true)
                )}
              </div>

              {totalPaginasArquivados > 1 ? (
                <div className={styles.pagination}>
                  <button
                    type="button"
                    disabled={paginaArquivados <= 1}
                    onClick={() =>
                      setPaginaArquivados((atual) => Math.max(1, atual - 1))
                    }
                  >
                    <ChevronLeft size={17} />
                  </button>
                  <span>
                    Página {paginaArquivados} de {totalPaginasArquivados}
                  </span>
                  <button
                    type="button"
                    disabled={paginaArquivados >= totalPaginasArquivados}
                    onClick={() =>
                      setPaginaArquivados((atual) =>
                        Math.min(totalPaginasArquivados, atual + 1)
                      )
                    }
                  >
                    <ChevronRight size={17} />
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}
        </section>
      </main>

      <PessoaCadastroModal
        aberto={modalCadastro}
        pessoa={pessoaEditando}
        sincronizando={sincronizandoFicha}
        avisoSincronizacao={avisoSincronizacao}
        tituloSingular={tituloSingular}
        ehSaude={ehSaude}
        camposPadrao={camposPadrao}
        camposPersonalizados={camposPersonalizados}
        podeSalvar={pessoaEditando ? podeEditar && pessoaEditando.status !== "arquivado" : podeCriar}
        podePersonalizar={podePersonalizar}
        onOpenCampos={() => setModalCampos(true)}
        onClose={() => { fichaGeracao.current++; setSincronizandoFicha(false); setModalCadastro(false); }}
        onSaved={async (_pessoaId, mensagemSucesso) => {
          setMensagem(mensagemSucesso);
          setModalCadastro(false);
          await carregar();
        }}
      />

      {pessoaParaArquivar ? (
        <div
          className={styles.overlay}
          onMouseDown={() => {
            if (!arquivando) setPessoaParaArquivar(null);
          }}
        >
          <section
            className={`${styles.modal} ${styles.confirmModal}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirmar-arquivamento-titulo"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className={styles.confirmBody}>
              <div className={styles.confirmIcon}>
                <Archive size={22} />
              </div>
              <div>
                <span className={styles.eyebrow}>Confirmar arquivamento</span>
                <h2 id="confirmar-arquivamento-titulo">
                  Arquivar {pessoaParaArquivar.nome}?
                </h2>
                <p>
                  O cadastro será movido para a seção “Arquivados” e poderá ser
                  restaurado depois.
                </p>
              </div>
            </div>

            {erro ? <div className={styles.confirmError}>{erro}</div> : null}

            <footer className={styles.confirmFooter}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setPessoaParaArquivar(null)}
                disabled={arquivando}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => void arquivarPessoa()}
                disabled={arquivando}
              >
                {arquivando ? "Arquivando..." : "Arquivar"}
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {modalCampos ? (
        <div className={styles.overlay} onMouseDown={() => setModalCampos(false)}>
          <section
            className={`${styles.modal} ${styles.fieldsModal}`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className={styles.modalHeader}>
              <div>
                <span className={styles.eyebrow}>Personalização</span>
                <h2>Campos do cadastro</h2>
              </div>
              <button type="button" onClick={() => setModalCampos(false)}>
                <X size={20} />
              </button>
            </header>
            <div className={styles.modalBody}>
              <div className={styles.formGrid}>
                <label className={styles.field}>
                  <span>Nome do campo</span>
                  <input
                    value={campoNome}
                    onChange={(event) => setCampoNome(event.target.value)}
                  />
                </label>
                <label className={styles.field}>
                  <span>Tipo</span>
                  <select
                    value={campoTipo}
                    onChange={(event) =>
                      setCampoTipo(event.target.value as Campo["tipo"])
                    }
                  >
                    <option value="texto">Texto</option>
                    <option value="texto_longo">Texto longo</option>
                    <option value="numero">Número</option>
                    <option value="data">Data</option>
                    <option value="booleano">Sim ou não</option>
                    <option value="select">Lista de opções</option>
                  </select>
                </label>
                {ehSaude ? (
                  <label className={styles.field}>
                    <span>Seção</span>
                    <select
                      value={campoEscopo}
                      onChange={(event) =>
                        setCampoEscopo(event.target.value as Campo["escopo"])
                      }
                    >
                      <option value="pessoa">Cadastro geral</option>
                      <option value="paciente">Dados do paciente</option>
                    </select>
                  </label>
                ) : null}
                <label className={styles.checkField}>
                  <input
                    type="checkbox"
                    checked={campoObrigatorio}
                    onChange={(event) =>
                      setCampoObrigatorio(event.target.checked)
                    }
                  />
                  <span>Campo obrigatório</span>
                </label>
                {campoTipo === "select" ? (
                  <label className={`${styles.field} ${styles.fullField}`}>
                    <span>Opções, uma por linha</span>
                    <textarea
                      value={campoOpcoes}
                      onChange={(event) => setCampoOpcoes(event.target.value)}
                    />
                  </label>
                ) : null}
              </div>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => void criarCampo()}
                disabled={salvandoCampo}
              >
                <Plus size={17} />
                {salvandoCampo ? "Criando..." : "Adicionar campo"}
              </button>

              <div className={styles.customFieldsList}>
                {camposPersonalizados.length === 0 ? (
                  <p>Nenhum campo personalizado.</p>
                ) : (
                  camposPersonalizados.map((campo) => (
                    <div key={campo.id}>
                      <span>
                        <strong>{campo.nome}</strong>
                        <small>
                          {campo.tipo} ·{" "}
                          {campo.escopo === "paciente"
                            ? "Dados do paciente"
                            : "Cadastro geral"}
                        </small>
                      </span>
                      <button
                        type="button"
                        onClick={() => void desativarCampo(campo)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ))
                )}
              </div>
              {erro ? <div className={styles.error}>{erro}</div> : null}
            </div>
          </section>
        </div>
      ) : null}

      {mensagem ? (
        <FeedbackToast
          success={mensagem}
          onSuccessDismiss={() => setMensagem("")}
        />
      ) : null}
    </>
  );
}
