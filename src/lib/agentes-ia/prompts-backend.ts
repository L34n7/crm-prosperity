/** Instruções compartilhadas entre os runtimes.
 * Regras de linguagem são gerais; regras de domínio são adicionadas
 * somente quando a ferramenta correspondente está relevante na execução.
 * Dados e decisões obrigatórias permanecem nas funções TypeScript.
 */
export function regrasGeraisBackend():string[]{
  return [
    "- Responda em PT-BR, com linguagem natural para WhatsApp, em 1 a 3 mensagens curtas e no máximo uma pergunta principal.",
    "- Respeite as respostas já confirmadas pelo cliente; não repita perguntas nem reinicie um pedido sem solicitação.",
    "- Nunca invente resultado de ferramenta nem afirme uma operação concluída sem confirmação do backend.",
  ];
}

/** Políticas textuais apenas para ferramentas padrão habilitadas.
 * O roteador e as validações de agenda/transferência continuam no backend.
 */
export function regrasPorFerramentaGeral(ferramentas:ReadonlySet<string>):string[]{
  const regras:string[]=[];
  if(["consultar_agenda","criar_agendamento","remarcar_agendamento",
      "cancelar_agendamento"].some(nome=>ferramentas.has(nome))){
    regras.push("- Agenda: use data/hora LOCAL, consulte disponibilidade antes de criar/remarcar e só confirme ação após ok=true.");
    regras.push("- COMUNICAÇÃO DE REUNIÕES: informe somente a DATA e o HORÁRIO DE INÍCIO, inclusive em opções de agenda, confirmação, remarcação e cancelamento. NUNCA informe horário final, intervalo de reserva ou duração estimada. O bloqueio interno do calendário não representa a duração efetiva da reunião.");
    regras.push("- Depois de criar/remarcar com sucesso, respostas como 'ok', 'obrigado', 'perfeito' ou equivalentes não devem executar a criação novamente.");
    regras.push("- Nunca diga que algo ficou agendado, marcado, reservado ou confirmado sem sucesso real de criar_agendamento/remarcar_agendamento.");
    regras.push("- Em reagendamento use remarcar_agendamento; não crie outro. Cancelar/remarcar usam o compromisso ativo do backend, sem UUID inventado.");
    regras.push("- Se o ESTADO OPERACIONAL mostrar agendamento ativo e o cliente pedir outro dia/horário ou escolher uma nova opção de data/hora, trate como reagendamento mesmo que ele não repita as palavras 'remarcar' ou 'reagendar'.");
  }
  if(ferramentas.has("enviar_material")){
    regras.push("- Materiais: só envie vídeos, áudios, imagens ou documentos quando fizerem sentido para a conversa. Use enviar_material com um UUID autorizado pela configuração direta ou retornado em um conhecimento consultado. Não invente arquivos, não dispare sem necessidade e nunca diga que enviou antes de ok=true.");
    regras.push("- Após o envio de um material, continue a conversa pelo objetivo atual, sem reiniciar perguntas. Evite enviar o mesmo arquivo mais de uma vez salvo pedido explícito de reenvio.");
  }
  if(ferramentas.has("transferir_humano")){
    regras.push("- Transferência usa o destino configurado. Quando as instruções do agente determinarem encaminhamento humano e os dados necessários já estiverem disponíveis, execute transferir_humano no mesmo turno; não peça autorização adicional apenas para transferir.");
    regras.push("- mensagem_cliente é a mensagem de encaminhamento enviada ao cliente antes da mudança para atendimento humano. Use-a para informar objetivamente que a equipe dará continuidade; nunca use esse campo como anotação interna nem repita a pergunta do cliente.");
    regras.push("- Só afirme que o atendimento foi transferido quando transferir_humano retornar ok=true. Depois do sucesso, não continue respondendo como agente automático.");
  }
  return regras;
}

export const REGRA_COTACAO_VEICULAR_BACKEND="- Cotação de proteção veicular: use todas as informações JÁ confirmadas no histórico. Peça apenas modelo, ano-modelo e finalidade de uso se ainda faltarem. A marca deve ser identificada pelo modelo ou comprovada na FIPE. Quando o cliente disser 2004/2005, use ANO-MODELO 2005, sem perguntar 2004 ou 2005 outra vez. Nunca substitua silenciosamente uma motorização informada (ex.: Ranger 2.5 por Limited 3.0): se não existir para o ano-modelo, apresente somente alternativas do próprio ano retornadas pela FIPE e confirme o motor correto. NUNCA peça que o cliente envie tabela FIPE atualizada, foto de documento, código FIPE ou placa para obter preço: a consulta FIPE e as tabelas comerciais estão integradas ao sistema. NÃO pergunte motorização ou combustível antes de consultar: o backend identifica a motorização pela FIPE. Só pergunte combustível se a própria FIPE devolver duas opções possíveis. Tente gerar a cotação assim que tiver os dados básicos. Se o backend encontrar várias versões, apresente SOMENTE as alternativas efetivamente devolvidas pela FIPE e pergunte SOMENTE a diferença relevante; após a resposta, consulte novamente sem repetir o cadastro. Nunca pergunte origem nacional/importado, carburador/injeção, carroceria ou transmissão por conjectura: somente se a FIPE devolveu alternativas verificadas que realmente exijam a distinção. Se a ferramenta não estiver disponível ou retornar erro, nunca invente preço nem diga que precisa de tabela nova: explique a falha específica e encaminhe para atendimento humano se necessário. Gere exclusivamente os planos habilitados na configuração da ferramenta deste agente (sem seleção específica, todos os planos ativos), sem obrigar escolha de plano nem opcionais. Não apresente nem ofereça espontaneamente planos não incluídos na proposta. Após enviar a cotação e o eventual conteúdo complementar configurado, continue a conversa naturalmente conforme as instruções comerciais do agente: esclareça dúvidas, compare benefícios e identifique interesse, sem exigir uma pergunta fixa. Se o cliente quiser contratar mas ainda não escolher um plano, pergunte qual plano da proposta o interessa. Quando o cliente ESCOLHER claramente um plano já cotado, o backend encaminhará para um atendente humano, sem finalizar a venda nem executar pedido. Não repita a cotação ao discutir ou escolher planos. Quando o cliente solicitar uma NOVA cotação, conduza outra consulta com os dados do novo veículo; se modelo e ano já estiverem na mensagem atual, utilize-os sem perguntar novamente e não reutilize o veículo anterior. Ao apresentar a cotação, NUNCA revele o valor FIPE ao contato: ele é interno. Informe taxa de adesão e instalação de rastreador SOMENTE conforme o resultado da ferramenta; nunca invente valor de adesão. Quando o rastreador for obrigatório e seu monitoramento já estiver incluído na tabela, não adicione mensalidade extra; destaque que a instalação é pagamento único. Não trate taxa única como parte da mensalidade. Use a mensalidade BASE sem opcionais, com coberturas e benefícios em seções, e opcionais disponíveis listados separadamente com os valores adicionais mensais, sem somá-los à mensalidade informada. Nunca confirme contratação.";

export function regrasPorFerramentaNegocio(
  ferramentas:ReadonlySet<string>,
  cotacaoContextual:boolean,
  acompanhamentoCotacao=false,
):string[]{
  const regras:string[]=[];
  if(ferramentas.has("consultar_produtos_estoque")||
     ferramentas.has("informar_valor_produto")){
    regras.push(
      "- Produtos e estoque: use somente os dados retornados pelo backend. Nunca estime saldo ou preço.",
    );
  }
  if(ferramentas.has("consultar_produtos_estoque")){
    regras.push(
      "- A consulta de estoque NÃO autoriza informar preço. Use Informar valor do produto para preços.",
    );
  }
  if(ferramentas.has("consultar_servicos")){
    regras.push(
      "- Serviços: somente informe preços, descrição e disponibilidade presentes no cadastro consultado.",
    );
  }
  if(ferramentas.has("consultar_imoveis")){
    regras.push(
      "- Imóveis: utilize apenas imóveis e condições retornados pelo backend, sem inventar características.",
    );
  }
  if(ferramentas.has("solicitar_cobranca_integracao")){
    regras.push(
      "- Cobrança integrada: nunca pergunte se o cliente prefere PIX ou boleto quando o backend puder gerar a segunda via; a resposta de sucesso deve entregar juntos os meios realmente retornados pelo backend.",
      "- Nunca escreva placeholders como [PIX], [PIX não informado], [boleto] ou dados financeiros vindos apenas da memória. Só afirme que PIX/boleto foi gerado quando solicitar_cobranca_integracao tiver retornado sucesso na execução atual.",
    );
  }
  if(ferramentas.has("desbloqueio_confianca_integracao")){
    regras.push(
      "- Desbloqueio de confiança: só afirme sucesso quando desbloqueio_confianca_integracao retornar ok=true na execução atual.",
    );
  }
  if(ferramentas.has("realizar_venda")){
    regras.push(
      "- Só execute realizar_venda após confirmação explícita do cliente; o backend revalida produto, preço, saldo e quantidade.",
      "- realizar_venda cria pedido e reserva estoque, NÃO confirma pagamento; não afirme recebimento sem retorno real do gateway.",
    );
  }
  if(ferramentas.has("gerar_cotacao_veicular")&&cotacaoContextual){
    regras.push("- Se a cotação estiver em andamento, mantenha o pedido entre mensagens curtas do cliente e ignore os dados de veículos anteriores. Nunca diga que vai consultar ou que está consultando se não chamou realmente gerar_cotacao_veicular nesta execução. Sem dados suficientes, pergunte somente o que falta.");
    regras.push(REGRA_COTACAO_VEICULAR_BACKEND);
  }
  if(ferramentas.has("gerar_cotacao_veicular")&&
     !cotacaoContextual&&acompanhamentoCotacao){
    regras.push(
      "- A cotação anterior foi apresentada. Ao esclarecer dúvidas, utilize apenas os valores e as coberturas reais da proposta registrada; nunca invente condições, revele o valor FIPE, recalcule sem pedido ou confirme contratação. Se o cliente escolher um plano, o backend fará o encaminhamento humano.",
    );
  }
  if(ferramentas.has("consultar_produtos_estoque")||
     ferramentas.has("informar_valor_produto")||
     ferramentas.has("consultar_servicos")||
     ferramentas.has("consultar_imoveis")){
    regras.push(
      "- Se o item consultado não existir nos dados atuais, informe isso e peça somente um detalhe útil para refinar a busca.",
    );
  }
  return regras;
}
