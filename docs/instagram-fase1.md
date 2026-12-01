# Instagram — Fase 1 (CRM Prosperity)

Implementação nativa em Next.js / React / TypeScript / Supabase. Piloto disponível **somente** para a empresa operacional CRM Prosperity (`4fc69d8c-52e3-4756-aaa1-d86db217c376`). A empresa homônima de testes não recebe acesso.

## Banco de dados

- `integracoes_instagram`: contas profissionais autorizadas, token AES-256-GCM apenas no servidor, status e webhook.
- `instagram_contatos`: associa o Instagram-scoped sender ID ao contato interno.
- `contatos.instagram_user_id`: identidade única de origem Instagram; **não inventar telefone**.
- `conversas.integracao_instagram_id` + `conversas.canal = instagram`: conversa compartilhada com WhatsApp, setores, histórico e protocolo.
- `mensagens`: armazenamento unificado, `mensagem_externa_id` único para idempotência.
- `instagram_registrar_mensagem`: transação PostgreSQL atômica, serializada e restrita ao backend (service_role).

Migration: `supabase/migrations/202611280001_integracao_instagram_fase1.sql`.

## Meta / produção

1. No app Meta Developers, adicionar Instagram API with Unified Login; configurar `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`, `instagram_content_publish` e `instagram_manage_insights`.
2. Registrar a URL HTTPS de callback `https://SEU_DOMINIO/api/integracoes-instagram/callback` no produto Instagram.
3. Configurar o objeto de webhook **Instagram**, campo `messages`, callback `https://SEU_DOMINIO/api/webhooks/instagram` e verificar token. Aprovação de acesso avançado é necessária conforme o modo e público do app.
4. Definir **na Vercel (ambiente servidor)**:
   - `INSTAGRAM_CONFIG_ID`: ID da configuração Meta (login unificado);
   - `INSTAGRAM_APP_ID`: Meta App ID; se ausente, usa `META_APP_ID` já existente;
   - `INSTAGRAM_APP_SECRET`: Meta App Secret; se ausente, usa `META_APP_SECRET` já existente;
   - `INSTAGRAM_PILOT_ACCOUNT_ID`: ID da conta Instagram de testes, obrigatório para distinguir contas quando a Meta retornar múltiplos ativos;
   - `INSTAGRAM_REDIRECT_URI`: callback HTTPS exatamente igual ao cadastrado na Meta;
   - `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`: segredo para o desafio GET do webhook;
   - `INSTAGRAM_TOKEN_ENCRYPTION_KEY`: chave aleatória de 32 bytes em base64 ou hex, mantida constante entre deploys.
   - O token SUAT do Unified Login tem validade determinada pela configuração (sem expiração no modelo selecionado) e não usa ig_refresh_token.
5. Acessar `/instagram` como Administrador da empresa piloto, conectar uma conta profissional e enviar mensagem de outra conta IG.
6. Aguardar um Direct na caixa `/conversas?canal=instagram`; assumir e responder dentro da janela de 24h.

## Limites da Fase 1

- Suporta conexão, texto de Direct (anexos recebidos com links quando disponíveis), webhook assinado e atendimento manual; não executa IA nem fluxo por canal.
- Não executa disparos, templates WhatsApp, automações por comentários nem mensagem iniciada fora da janela.
- Mensagens enviadas fora do CRM, diretamente no app Instagram, não são importadas (webhook echo ignorado).
- Não há sincronização retroativa de Directs anteriores à integração.
- O webhook e token dependem de configuração/ativação real no app Meta; módulo instalado **não equivale** a autorização Meta concluída.

## Atualização para Unified Login

- OAuth: `facebook.com/v27.0/dialog/oauth` com `config_id`, `state`, `response_type=code` e `override_default_response_type=true`; sem scopes no link.
- Token: troca de código no `graph.facebook.com/v27.0/oauth/access_token` usando credenciais do App Meta.
- Descoberta da conta: `GET /me/assigned_instagram_accounts` com token SUAT; **não** tratar `/me` como conta Instagram.
- Usar o ID Instagram autorizado para mensagens e subscrição de webhook no `graph.facebook.com/v27.0`.
- Assinatura por conta da Fase 1: somente `messages`. Comentários, Stories e outros eventos dependem de novos handlers antes de liberar automações.
- Se Meta não retornar a conta de teste nos ativos, conexão é rejeitada com segurança (nunca inventar conta ou salvar um token sem vínculo).

## Autorização em janela menor

- Os botões "Conectar Instagram" abrem o Unified Login em uma janela de até 680 × 780 px (centrada e redimensionável); browsers mobile e bloqueadores de popup continuam com navegação na aba.
- O contexto popup é indicado por prefixo no `state` (validado pelo cookie HttpOnly existente), sem alterar a `redirect_uri` aprovada pela Meta.
- Após o callback do servidor, a janela de retorno envia um resultado sem segredos à aba original via `postMessage` da mesma origem e `BroadcastChannel`; a lista de contas atualiza automaticamente.
- Mantém o Facebook Login for Business exigido pelo Unified Login. A tela inicial (Facebook ou Instagram) é controlada pela Meta, não substituída por endpoints não documentados.

## Fase 2 — primeiro lote (piloto Instagram)

- Criar regras independentes por conta em `instagram_regras_automacao`, sempre pausadas por padrão, ativadas por administrador.
- Gatilhos: mensagem de Direct com palavra-chave, resposta a Story identificada no webhook `message.reply_to.story`, comentário em post/Reel no webhook `changes.field=comments`.
- Resposta: texto simples. Comentários recebem um único Direct privado por comentário, dentro das regras da Meta. A assinatura `comments` é solicitada à Meta ao criar uma regra desse tipo.
- Execuções idempotentes por evento em `instagram_automacao_eventos`; não responder novamente em webhook duplicado.
- Respeitar o campo do contato `automacoes_desabilitadas` e não competir com atendente humano nas conversas assumidas.
- Suporte a envio manual de JPG, PNG, MP4, áudio compatível e PDF até 4,2 MB pelo módulo Conversas; arquivo armazenado no bucket público `midias` com nome aleatório. Por ora, legendas devem ser enviadas como mensagem de texto separada.
- Exibição de imagens recebidas diretamente no balão de mensagem e indicação específica para mídia temporária/não suportada; fotos de visualização única não têm bytes disponíveis pela API.
- A aplicação ainda NÃO integra agente de IA aos eventos Instagram, nem executa nós do fluxograma WhatsApp para Instagram. São etapas futuras; a base atual são respostas simples.

## Editor visual Instagram — execução linear (próxima evolução)

- A tela Instagram permite criar um fluxo no construtor visual existente `/fluxos?fluxo=ID`, com `canal=instagram`, sem alterar o comportamento WhatsApp.
- No fluxo Instagram, conecte **Início -> Texto -> ... -> Encerrar**, com no máximo 12 blocos e 5 mensagens de até 1.000 caracteres. Nesta etapa, o encerramento finaliza somente a execução do fluxo, não a conversa.
- Ative o fluxo no editor visual; depois vincule-o a uma regra de Direct ou resposta a Story na página Instagram. Regras criadas permanecem pausadas até ativação manual.
- O executor é exclusivo para mensagens Instagram. Executa somente nós suportados; ramificações, esperas/delays, botões, mídia, transferências, nós de IA e demais ações ainda não são executados no fluxo Instagram.
- O sistema não permite ligar fluxo visual à resposta privada por comentário porque Meta restringe a primeira resposta privada a uma mensagem. Automação simples por comentário continua disponível.
- Regra com fluxo é validada ao criar/ativar e novamente na execução. A tabela `instagram_automacao_eventos` impede execuções duplicadas de webhook.
- **A integração com agente de IA completo ainda é futura**, para manter o consumo de tokens, ferramentas, histórico e permissões alinhados com os recursos existentes.

## Áudio Instagram (correção de envio)

- O envio de áudios pelo Direct aceita M4A com codec AAC no container MP4 (`audio/mp4`).
- MP3 anexado e gravações realizadas pelo navegador (WebM/Opus) são convertidos pelo backend nativo Next.js/FFmpeg para M4A/AAC antes do upload; outros áudios enviados pelo formulário também são normalizados.
- A conversão é isolada do canal Instagram. A rota WhatsApp mantém o processamento de mensagens de voz com OGG/Opus.
- O FFmpeg está incluído no empacotamento da rota `/api/mensagens/media` para o ambiente Vercel.
- Limite atual do piloto: 4,2 MB de entrada e saída. Mídias rejeitadas pela Meta não são salvas como enviadas.

## Fluxos multicanal WhatsApp + Instagram (piloto)

- Em **Fluxos > Criar/Editar**, o campo **Integrações** exibe **WhatsApp e Instagram**. É possível selecionar uma ou mais integrações de cada canal no mesmo fluxo.
- O campo legado `configuracao_json.integracoes_whatsapp` continua intacto e determina o escopo no motor WhatsApp. As contas Instagram ficam em `configuracao_json.integracoes_instagram.ids`, **opcional e vazio por padrão**: nenhum fluxo existente passa a executar no Instagram sem seleção explícita.
- Fluxos com WhatsApp + Instagram continuam com `canal=whatsapp`; o engine WhatsApp e os metadados existentes permanecem isolados. Fluxos só do Instagram usam `canal=instagram`.
- Gatilhos de palavras-chave definidos no próprio fluxo (com condições "contém", "exata", "inicia com") e padrão podem ser usados em ambas as integrações. Regex permanece exclusivo do WhatsApp. Gatilhos Instagram extras (comentários e Story) seguem o módulo Instagram.
- O runtime Instagram próprio é chamado pelo webhook **após** regras explícitas do módulo Instagram. Antes de iniciar, confirma empresa piloto, conta selecionada, horário, atendimento humano, contato com automações desabilitadas e opção executar uma vez. Idempotência por `integracao_instagram_id,mensagem_externa_id`.
- Nós automatizados compatíveis: **Início**, **Enviar texto**, **Imagem** (JPG/PNG publicado em HTTPS), **Vídeo** (MP4 HTTPS), **Áudio** (M4A/AAC HTTPS), **Encerrar**. Mídias são enviadas via API oficial e legendas como mensagens de texto separadas.
- Outros tipos (perguntas/botões com ramificação, IA, transferência, agenda, disparos e PDF) aparecem com **ícone de Instagram com X** no React Flow e aviso no final do card e do painel de propriedades. O executor Instagram para no primeiro bloco incompatível e registra o motivo, **sem impactar a execução do mesmo fluxo no WhatsApp**.
- Nesta fase a execução IG segue somente caminhos com uma conexão de saída por nó e sem ciclos; múltiplas saídas, delay prolongado e nós avançados exigem evolução específica. O runtime limita 12 mensagens por interação e registra as execuções em `instagram_fluxo_execucoes` com RLS.
- A verificação de fluxo padrão no banco passou a avaliar conflitos do WhatsApp somente entre fluxos do canal WhatsApp, além da interseção explícita das contas Instagram entre quaisquer fluxos.
- **Fora do escopo atual:** automações Instagram de agentes IA, nós de ramificação, botões interativos, transferências e execução durável de longas sequências. Os nós WhatsApp originais não foram modificados.
- **Testes recomendados:** salvar fluxo compartilhado com um número WhatsApp e a conta @crmprosperity; verificar aviso IG em nó de botões; executar gatilho texto do mesmo fluxo nas duas contas; confirmar idempotência no webhook; testar mídia HTTPS e limite da janela Meta.

## Nó interativo, mensagens e agenda — 30/11/2026

- A tela React Flow agora exibe **somente o símbolo Instagram com X** nos nós incompatíveis; a orientação detalhada permanece no painel de configuração.
- O Instagram utiliza **estado persistente por conversa** em `instagram_fluxo_execucoes` (`aguardando`, `estado_json`, `no_atual_id`) e deduplicação por MID em `instagram_fluxo_eventos_consumidos`. A resposta sempre tenta retomar uma execução aguardando ANTES de acionar outro fluxo ou regra por palavra-chave.
- **Pergunta e Botões:** até 13 respostas rápidas com título de até 20 caracteres via API da Meta. Se a plataforma rejeitar ou as opções ultrapassarem limites, são enviadas como lista numerada em texto. A resposta pode ser número/código ou título textual, e a conexão é selecionada conforme o `condicao_json` do próprio editor.
- **Pergunta IA:** usa o mesmo interpretador de conexões do CRM e registra consumo de tokens. **Captura:** usa a normalização existente e persiste variáveis da pessoa em `instagram_fluxo_variaveis`; algumas variáveis (nome e e-mail) também atualizam o contato.
- **Transferência:** usa a mesma seleção de setores/atendentes, alterando fila ou atendimento humano da conversa Instagram.
- **Áudio, imagem, vídeo e arquivos:** API oficial por URL HTTPS; áudio M4A/AAC e arquivo PDF para esta versão. **Redirect:** envia texto do nó, seguido de linha em branco e link HTTPS.
- **Avaliação:** captura nota numérica, comentário opcional e salva em `atendimento_avaliacoes`. **Arquivo IA:** recebe imagem ou PDF e chama o analisador já usado no WhatsApp, registrando tokens; arquivos Office, anexos efêmeros e URLs privadas sem acesso da IA não são interpretados diretamente por esse mecanismo.
- **Estoque:** reutiliza `consultarEstoqueProduto`, consulta real e seleciona resultado/ramo; se houver vários produtos, aguarda a escolha do cliente antes de continuar.
- **Agenda:** busca agendamentos do contato, lista horários livres, pergunta data e opção, cria/remarca com validação de conflito e trava transacional PostgreSQL, e cancela agendamento próprio do contato. `agenda_escolher_horario` precisa anteceder `agenda_criar_agendamento` quando não houver horário no contexto.
- **Permanece exclusivo WhatsApp:** `agendar_disparo` (templates, janela e preços específicos do WhatsApp). **Checkout de pagamento ainda não liberado no Instagram:** a implementação atual depende de `automacao_execucoes`, transações e webhooks do processador de pagamentos; simplesmente mostrar um link não garantira a confirmação da compra, autorização da mercadoria nem continuidade pós-pagamento. Exige integração transacional de canal antes de retirar o X.
- O backend limita o total a 12 mensagens por entrada, até 35 passos por evento e até 5 visitas por bloco na mesma execução. Não ativa fluxos nem faz pagamentos de teste em contas reais.
- Testes recomendados: fluxo com `enviar_botoes` e resposta digitada, `pergunta_livre_ia` com dois destinos IA, `capturar_resposta` persistindo variável, transferência para setor, PDF, avaliação 1–5, agenda de teste e consulta de produto. A Meta pode restringir envios por janela de atendimento e permissões.

## Botões no Direct — Button Template (dez/2026)

- A variável de servidor **`INSTAGRAM_BUTTON_TEMPLATE_ENABLED=true`** ativa este envio; por padrão permanece desligada e o nó continua usando Quick Replies, até o campo `messaging_postbacks` ser habilitado e a autorização renovada.
- O nó **Pergunta com Botões** (`enviar_botoes`) usa o **Button Template** do Instagram para reproduzir os botões anexados à mensagem (1–3 botões `postback`, título de até 20 caracteres e texto da pergunta até 640 caracteres).
- O nó **Pergunta** (`pergunta_opcoes`) mantém **Quick Replies** com até 13 respostas rápidas, título de até 20 caracteres, que já existiam no runtime.
- Em contas que rejeitem Button Template, o envio tenta Quick Replies e depois lista de opções em texto, preservando a seleção por ID ou título. Esta mudança é isolada do Instagram; os nós WhatsApp não mudam.
- O webhook de `messaging_postbacks` é necessário para receber cliques em botões anexados. A inscrição na conta foi adicionada ao callback de autorização junto com `messages`. Habilite também o campo no app Meta Developers e **renove a autorização da conta Instagram já vinculada** após a publicação; a conexão existente não ganha nova inscrição retroativamente.
- O handler de mensagens já transforma `postback.payload` e `postback.title` em resposta e retoma a execução persistida. Validar em Direct móvel real que os botões aparecem e que cada ramo do fluxo avança ao clicar. Não confundir com `quick_replies`, cujo webhook é o campo `messages`.
