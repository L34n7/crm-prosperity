import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";

type Json = Record<string, unknown>;
function ipv4Publico(ip: string) {
  if (isIP(ip) !== 4) return false;
  const [a,b,c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 ||
    (b === 88 && c === 99))) || (a === 198 && (b === 18 || b === 19 ||
    (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}

export function urlRecurso(base: string, endpoint: string) {
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || (url.port && url.port !== "443") ||
      !url.hostname.includes(".") || isIP(url.hostname)) {
    throw new Error("Informe uma URL HTTPS pública, sem credenciais, parâmetros ou porta alternativa.");
  }
  if (!endpoint.startsWith("/") || endpoint.startsWith("//") ||
      /[\\?#\s]/.test(endpoint) || endpoint.length > 500) {
    throw new Error("Informe somente o caminho do recurso, começando por /, sem parâmetros.");
  }
  const destino = new URL(endpoint, url.origin);
  if (destino.origin !== url.origin) throw new Error("O recurso deve pertencer ao mesmo servidor.");
  return destino;
}

export function parametrosRecurso(raw: unknown): Record<string,string> {
  if (!Array.isArray(raw) || raw.length > 30) throw new Error("Informe até 30 parâmetros.");
  const valores: Record<string,string> = Object.create(null);
  for (const item of raw) {
    if (!item || typeof item !== "object") throw new Error("Parâmetro inválido.");
    const chave = String(item.key || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(chave) ||
        /^(token|app|authorization|__proto__|constructor|prototype)$/i.test(chave) ||
        Object.hasOwn(valores,chave)) throw new Error("Chave de parâmetro inválida ou repetida.");
    if (typeof item.value !== "string" || item.value.length > 4000)
      throw new Error("Valor de parâmetro inválido.");
    valores[chave] = item.value;
  }
  return valores;
}

// Apenas estrutura e tipos: não envia ou grava dados pessoais, segredos ou links financeiros.
function estrutura(valor: unknown, nivel = 0): unknown {
  if (nivel >= 7) return "[limite de profundidade]";
  if (valor === null) return null;
  if (Array.isArray(valor)) return valor.length
    ? { quantidade: valor.length, amostra: valor.slice(0,2).map(v => estrutura(v,nivel+1)) }
    : [];
  if (typeof valor === "object") {
    const resultado: Json = Object.create(null);
    for (const [k,v] of Object.entries(valor as Json).slice(0,60)) {
      if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(k) || /\d{5,}/.test(k)) continue;
      resultado[k] = estrutura(v,nivel+1);
    }
    return resultado;
  }
  return "[" + typeof valor + "]";
}

export async function testarRecurso(params: {
  base: string; endpoint: string; metodo: "GET"|"POST"; formato: "query"|"form"|"json";
  tipo: string; token: string; app: string; valores: Record<string,string>;
  validarJson?: (dados: unknown) => void;
}) {
  const url = urlRecurso(params.base, params.endpoint);
  const inicio = Date.now();
  const enderecos = await lookup(url.hostname,{all:true,verbatim:true});
  if (!enderecos.length || enderecos.some(x => x.family === 4 && !ipv4Publico(x.address)))
    throw new Error("O servidor não possui um endereço público permitido.");
  const ip = enderecos.find(x => x.family === 4 && ipv4Publico(x.address));
  if (!ip) throw new Error("O testador requer um servidor com IPv4 público.");
  const valores = { ...params.valores, ...(params.tipo === "sgp" ? {token:params.token,app:params.app} : {}) };
  const headers: Record<string,string> = {Host:url.host,Accept:"application/json"};
  if (params.tipo !== "sgp" && params.token) headers.Authorization = "Bearer " + params.token;
  let corpo = "";
  if (params.metodo === "GET" || params.formato === "query") {
    for (const [k,v] of Object.entries(valores)) url.searchParams.set(k,v);
  } else {
    corpo = params.formato === "json" ? JSON.stringify(valores) : new URLSearchParams(valores).toString();
    headers["Content-Type"] = params.formato === "json" ? "application/json" : "application/x-www-form-urlencoded";
    headers["Content-Length"] = String(Buffer.byteLength(corpo));
  }
  // Conecta ao IP já validado, mantendo SNI e TLS do hostname original. Não segue redirects.
  return await new Promise<{http_status:number;duracao_ms:number;resposta_json:unknown}>((resolve,reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const req = request({hostname:ip.address,servername:url.hostname,port:443,
      path:url.pathname+url.search,method:params.metodo,headers,agent:false,
      rejectUnauthorized:true}, res => {
      const partes: Buffer[] = [];
      let tamanho = 0;
      res.on("data",(chunk:Buffer) => {
        tamanho += chunk.length;
        if (tamanho > 512*1024) { req.destroy(new Error("Resposta acima de 512 KB.")); return; }
        partes.push(chunk);
      });
      res.on("error",reject);
      res.on("end",() => {
        let json: unknown;
        let bruto: unknown;
        let jsonValido = false;
        try {
          bruto = JSON.parse(Buffer.concat(partes).toString("utf8"));
          jsonValido = true;
          json = estrutura(bruto);
        } catch { json = {tipo:"Resposta não JSON",bytes:tamanho}; }
        const status = res.statusCode || 500;
        if (params.validarJson && status >= 200 && status < 300) {
          try {
            if (!jsonValido) throw new Error("O sistema externo não retornou JSON válido.");
            params.validarJson(bruto);
          } catch (error) { reject(error); return; }
        }
        resolve({http_status:status,duracao_ms:Date.now()-inicio,resposta_json:json});
      });
    });
    timer = setTimeout(() => req.destroy(new Error("Tempo limite de 12 segundos excedido.")),12000);
    req.on("error",() => { clearTimeout(timer); reject(new Error("Falha de comunicação HTTPS ou limite de resposta excedido.")); });
    req.on("close",() => clearTimeout(timer));
    req.end(corpo || undefined);
  });
}
