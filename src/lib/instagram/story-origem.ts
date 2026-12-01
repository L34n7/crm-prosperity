// Formatos de referência ao Story em webhooks e respostas da API Graph.
// Extrair apenas identificadores relacionados explicitamente ao Story:
// reply_to.id isolado é uma mensagem comum, não um Story.
type Registro = Record<string,unknown>;
function reg(valor:unknown):Registro|null {
  return valor && typeof valor==="object" && !Array.isArray(valor)
    ? valor as Registro : null;
}
function id(valor:unknown):string|null {
  if(typeof valor!=="string"&&typeof valor!=="number")return null;
  const s=String(valor).trim();
  return s && s.length<=120 ? s : null;
}
function idsDeStory(valor:unknown):string[] {
  if(Array.isArray(valor))return valor.flatMap(idsDeStory);
  if((typeof valor==="string"||typeof valor==="number") && /^\d{8,30}$/.test(String(valor)))
    return [String(valor)];
  const objeto=reg(valor);
  if(!objeto)return [];
  return [id(objeto.id),id(objeto.story_id),
    ...idsDeStory(objeto.story),...idsDeStory(objeto.data)].filter(
    (item):item is string=>Boolean(item)
  );
}
export function idsStoryMensagemInstagram(mensagem:unknown):string[] {
  const obj=reg(mensagem);
  if(!obj)return [];
  const reply=reg(obj.reply_to);
  const attachments=Array.isArray(obj.attachments)?obj.attachments:[];
  const ids=[
    ...idsDeStory(reply?.story),
    ...idsDeStory(obj.story),
    ...idsDeStory(reg(obj.story_reply)?.story),
    ...idsDeStory(obj.story_reply),
    id(obj.story_id),
    id(reply?.story_id),
  ];
  for(const attachment of attachments) {
    const a=reg(attachment);
    if(a?.type!=="story_reply")continue;
    const payload=reg(a.payload);
    ids.push(...idsDeStory(payload?.story),id(payload?.story_id));
  }
  return [...new Set(ids.filter((v):v is string=>Boolean(v)))];
}
export function idsStoryGraphInstagram(resposta:unknown):string[] {
  const obj=reg(resposta);
  if(!obj)return [];
  const reply=reg(obj.reply_to);
  return [...new Set([
    ...idsDeStory(obj.story),
    ...idsDeStory(reply?.story),
    ...idsDeStory(obj.story_reply),
    id(obj.story_id),
  ].filter((v):v is string=>Boolean(v)))];
}
