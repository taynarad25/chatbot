const moment = require("moment-timezone");
const db = require("../db");
const { REDES } = require("./redes");
const { obterFormularioEvento } = require("./formularioEvento");
const { notificarMultimidia, notificarSecretaria } = require("./secretaria");
const { unificarEventosPreparacaoLimpeza, identificarInfoPreparacaoLimpeza, extrairFaixaHorarioTexto } = require("./agenda");
const { obterUsuarioPorTelefone, obterLideresPorDepartamento } = require("../web/lideres");
const {
  verificarEnvioRemoto,
  registrarEnvioRemoto,
  obterPeriodoSemana,
  obterPeriodoDia,
  URL_PLANILHA_LOGS_PADRAO,
} = require("./logsEnvioSheet");

// Cache em memória para garantir proteção contra duplicidades em tempo de execução
const lembretesEnviadosMemoria = new Set();
let agendadorAtivo = null;
let executandoAgendadorGlobal = false;

function normalizarChaveLembrete(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function ehHorarioComercialEnvio(data = new Date(), ignorarEnv = false) {
  if (!ignorarEnv && process.env.NODE_ENV === "test") return true;
  const m = moment.tz(data, "America/Sao_Paulo");
  const hora = m.hour();
  return hora >= 8 && hora < 18;
}

function formatarDataBrasil(isoOrDateStr) {
  if (!isoOrDateStr) return "";
  const str = String(isoOrDateStr).trim();
  if (str.includes(" a ")) {
    return str
      .split(" a ")
      .map((p) => formatarDataBrasil(p.trim()))
      .join(" a ");
  }
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return str;
}

function normalizarDataParaIso(dataStr) {
  if (!dataStr) return "";
  const s = String(dataStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const match = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (match) {
    const d = match[1].padStart(2, "0");
    const m = match[2].padStart(2, "0");
    const y = match[3] ? (match[3].length === 2 ? `20${match[3]}` : match[3]) : new Date().getFullYear().toString();
    return `${y}-${m}-${d}`;
  }
  try {
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    }
  } catch { }
  return "";
}

function extrairDatasEvento(ev) {
  let primeiroDia = "";
  let ultimoDia = "";
  let ehMultiplosDias = false;
  let dataExibicao = "";

  // 1. Google Calendar start / end
  if (ev?.start) {
    if (ev.start.dateTime) {
      primeiroDia = ev.start.dateTime.split("T")[0];
    } else if (ev.start.date) {
      primeiroDia = ev.start.date.split("T")[0];
    }
  }

  if (ev?.end) {
    if (ev.end.dateTime) {
      ultimoDia = ev.end.dateTime.split("T")[0];
      if (primeiroDia && ultimoDia && ultimoDia !== primeiroDia) {
        ehMultiplosDias = true;
      }
    } else if (ev.end.date) {
      // Data de término 'date' no Google Calendar é exclusiva
      const endD = new Date(`${ev.end.date}T00:00:00`);
      endD.setDate(endD.getDate() - 1);
      const anoFim = endD.getFullYear();
      const mesFim = String(endD.getMonth() + 1).padStart(2, "0");
      const diaFim = String(endD.getDate()).padStart(2, "0");
      ultimoDia = `${anoFim}-${mesFim}-${diaFim}`;
      if (primeiroDia && ultimoDia && ultimoDia !== primeiroDia) {
        ehMultiplosDias = true;
      }
    }
  }

  // 2. Consulta descricoes_eventos
  const titulo = ev?.summary || "";
  const tituloBase = titulo.replace(/\s*-\s*Sess[ãa]o\s*\d+/i, "").replace(/\s*\(Sess[ãa]o\s*\d+\)/i, "").trim();
  let descObj = null;
  try {
    const { buscarDescricaoEvento } = require("./descricaoEvento");
    descObj = buscarDescricaoEvento(titulo) || (tituloBase !== titulo ? buscarDescricaoEvento(tituloBase) : null);
  } catch { }

  if (descObj) {
    if (descObj.tipoDuracao === "consecutivo") {
      ehMultiplosDias = true;
      const h = Array.isArray(descObj.horarios) ? descObj.horarios[0] : descObj.horarios;
      if (h?.dataInicio) {
        const dIniIso = normalizarDataParaIso(h.dataInicio);
        if (dIniIso) primeiroDia = dIniIso;
      }
      if (h?.dataFim) {
        const dFimIso = normalizarDataParaIso(h.dataFim);
        if (dFimIso) ultimoDia = dFimIso;
      }
    } else if (descObj.tipoDuracao === "multiplo") {
      ehMultiplosDias = true;
      const blocos = Array.isArray(descObj.horarios) ? descObj.horarios : [descObj.horarios];
      const datasIso = blocos.map(b => normalizarDataParaIso(b.data)).filter(Boolean).sort();
      if (datasIso.length > 0) {
        primeiroDia = datasIso[0];
        ultimoDia = datasIso[datasIso.length - 1];
        if (datasIso.length > 1 && datasIso[0] !== datasIso[datasIso.length - 1]) {
          ehMultiplosDias = true;
        }
      }
    }
  }

  // 3. Consulta formularios_eventos
  if (!ehMultiplosDias) {
    try {
      const form = obterFormularioEvento(titulo) || (tituloBase !== titulo ? obterFormularioEvento(tituloBase) : null);
      if (form) {
        if (form.data && form.data.includes(" a ")) {
          ehMultiplosDias = true;
          const [d1, d2] = form.data.split(" a ").map(s => s.trim());
          const d1Iso = normalizarDataParaIso(d1);
          const d2Iso = normalizarDataParaIso(d2);
          if (d1Iso) primeiroDia = d1Iso;
          if (d2Iso) ultimoDia = d2Iso;
        } else if (form.payload) {
          let p = form.payload;
          if (typeof p === "string") {
            try { p = JSON.parse(p); } catch { }
          }
          if (p?.tipoDuracao === "consecutivo" || p?.tipoDuracao === "multiplo") {
            ehMultiplosDias = true;
          }
        }
      }
    } catch { }
  }

  if (ehMultiplosDias && primeiroDia && ultimoDia && primeiroDia !== ultimoDia) {
    const pBr = formatarDataBrasil(primeiroDia);
    const uBr = formatarDataBrasil(ultimoDia);
    dataExibicao = `${pBr} a ${uBr}`;
  } else if (primeiroDia) {
    dataExibicao = formatarDataBrasil(primeiroDia);
  }

  return {
    primeiroDia,
    ultimoDia: ultimoDia || primeiroDia,
    ehMultiplosDias,
    dataExibicao
  };
}

function formatarHoraBrasil(isoStr) {
  if (!isoStr || !isoStr.includes("T")) return "";
  try {
    const d = new Date(isoStr);
    const horas = String(d.getHours()).padStart(2, "0");
    const mins = String(d.getMinutes()).padStart(2, "0");
    return `${horas}:${mins}`;
  } catch {
    return "";
  }
}

function formatarJidWhatsApp(telefone) {
  if (!telefone) return "";
  let limpo = String(telefone).replace(/@.*$/, "").replace(/\D/g, "");
  if (!limpo) return "";
  if ((limpo.length === 10 || limpo.length === 11) && !limpo.startsWith("55")) {
    limpo = `55${limpo}`;
  }
  return `${limpo}@c.us`;
}

const ID_AGENDA_ENSAIOS = "fc012c51d15e9b272d4f955f504df24d816277da10194302f0ac1f04ae997e81@group.calendar.google.com";
const ID_AGENDA_REUNIOES = "b8f01bfd149139d388080ec63176c2556e6e1aedce184b84d37671c3d082d238@group.calendar.google.com";
const ID_AGENDA_ATENDIMENTO = "0a55126694643f39944faf173fe3acd127b2a52074c6ecc9e9ed4dc23edf8b57@group.calendar.google.com";

function ehEnsaio(ev) {
  if (!ev) return false;
  if (ev.calendarId === ID_AGENDA_ENSAIOS) return true;
  const titulo = (ev.summary || "").toLowerCase();
  return titulo.includes("ensaio");
}

function ehEnsaioEpifania(ev) {
  if (!ev) return false;
  const titulo = (ev.summary || "").toLowerCase();
  const desc = (ev.description || "").toLowerCase();
  const calId = (ev.calendarId || "").toLowerCase();
  const depto = (ev.departamento || "").toLowerCase();

  const ehDeEnsaio = ehEnsaio(ev) || titulo.includes("ensaio") || desc.includes("ensaio");
  if (!ehDeEnsaio) return false;

  // Ensaios ligados ao ministério de louvor Epifania (já são regra fixa da igreja)
  const ehEpifania =
    titulo.includes("epifania") ||
    desc.includes("epifania") ||
    depto.includes("epifania") ||
    calId.includes("epifania") ||
    titulo.includes("louvor") ||
    desc.includes("louvor") ||
    depto.includes("louvor");

  return ehEpifania;
}

function ehReuniao(ev) {
  if (!ev) return false;
  if (ev.calendarId === ID_AGENDA_REUNIOES) return true;
  const titulo = (ev.summary || "").toLowerCase();
  return /reuni[aã]o/i.test(titulo);
}

function ehAtendimentoPastoral(ev) {
  if (!ev) return false;
  if (ev.calendarId === ID_AGENDA_ATENDIMENTO) return true;
  const titulo = (ev.summary || "").toLowerCase();
  return titulo.includes("atendimento pastoral") || titulo.includes("atendimento");
}

function montarMensagemConfirmacaoAtendimento({ nome = "", horario = "", data = "", discipulo = "" } = {}) {
  const saudacao = nome ? `Olá, *${nome}*! Tudo bem?` : "Olá, Pastor! Tudo bem?";
  const dataFormatada = formatarDataBrasil(data);
  const infoHorario = horario ? ` às *${horario}*` : "";
  const infoData = dataFormatada ? `amanhã (${dataFormatada}${infoHorario})` : "amanhã";
  const infoDiscipulo = discipulo ? ` com *${discipulo}*` : "";
  return `${saudacao}\n\nPassando para saber: o atendimento pastoral${infoDiscipulo} agendado para ${infoData} está confirmado?`;
}

function registrarAgendamentoPastoral({ eventoId = "", pastorTelefone = "", pastorNome = "", discipulo = "", dataHora = "" } = {}) {
  if (!pastorTelefone) return false;
  try {
    const agora = new Date().toISOString();
    const telLimpo = String(pastorTelefone).replace(/\D/g, "");
    db.prepare(`
      INSERT INTO agendamentos_pastorais (eventoId, pastorTelefone, pastorNome, discipulo, dataHora, criadoEm)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(eventoId || "", telLimpo, pastorNome || "", discipulo || "", dataHora || "", agora);
    return true;
  } catch (err) {
    console.error("[Lembretes] Erro ao registrar agendamento pastoral:", err.message);
    return false;
  }
}

function buscarPastorAgendamento(eventoId, discipulo) {
  try {
    if (eventoId) {
      const row = db.prepare("SELECT * FROM agendamentos_pastorais WHERE eventoId = ? AND eventoId != '' ORDER BY id DESC LIMIT 1").get(eventoId);
      if (row) return row;
    }
    if (discipulo) {
      const termo = String(discipulo).trim().toLowerCase();
      if (termo.length >= 3) {
        const row = db.prepare("SELECT * FROM agendamentos_pastorais WHERE LOWER(discipulo) LIKE '%' || ? || '%' ORDER BY id DESC LIMIT 1").get(termo);
        if (row) return row;
      }
    }
    return null;
  } catch (err) {
    console.error("[Lembretes] Erro ao buscar pastor do agendamento:", err.message);
    return null;
  }
}

function montarMensagemConfirmacaoReuniao({ nome = "", reuniao = "", horario = "", data = "" } = {}) {
  const saudacao = nome ? `Olá, *${nome}*! Tudo bem?` : "Olá! Tudo bem?";
  const dataFormatada = formatarDataBrasil(data);
  const infoHorario = horario ? ` às *${horario}*` : "";
  const infoData = dataFormatada ? `amanhã (${dataFormatada}${infoHorario})` : "amanhã";
  const nomeReuniao = reuniao ? ` "*${reuniao}*"` : "";
  return `${saudacao}\n\nPassando para saber: a sua reunião${nomeReuniao} agendada para ${infoData} está confirmada?`;
}

function montarMensagemLembrete({
  nomeLider = "",
  evento = "",
  data = "",
  horario = "",
  local = "",
  departamento = "",
  docUrl = "",
  diasRestantes = 5,
  itensADefinir = [],
} = {}) {
  const saudacao = nomeLider ? `Olá, *${nomeLider}*! Tudo bem?` : "Olá! Tudo bem?";
  const dataFormatada = formatarDataBrasil(data);

  let msg =
    `🔔 *Lembrete de Evento Se Aproximando!*\n\n` +
    `${saudacao}\n\n` +
    `Faltam *${diasRestantes} dias* para a realização do seu evento:\n` +
    `📅 *Evento:* ${evento}\n`;

  if (departamento) {
    msg += `🏢 *Departamento/Ministério:* ${departamento}\n`;
  }
  if (dataFormatada) {
    msg += `📆 *Data:* ${dataFormatada}\n`;
  }
  if (horario) {
    msg += `⏰ *Horário:* ${horario}\n`;
  }
  if (local) {
    msg += `📍 *Local:* ${local}\n`;
  }

  msg +=
    `\nEstá tudo certo com os preparativos e alinhamentos?\n` +
    `Gostaria de adicionar mais alguma informação ao evento ou realizar alguma alteração? Se precisar de qualquer ajuste, é só responder esta mensagem.\n`;

  if (itensADefinir && itensADefinir.length > 0) {
    msg += `\n⚠️ *Itens que ficaram a definir/decidir no agendamento:*\n`;
    for (const item of itensADefinir) {
      msg += `• *${item.campo}:* _${item.valor}_\n`;
    }
    msg += `Por favor, nos informe por aqui o que ficou decidido sobre esses itens para mantermos tudo alinhado! 🙏\n`;
  }

  if (docUrl) {
    msg +=
      `\n📄 *Formulário de Agendamento Preenchido!*\n` +
      `Você pode conferir as informações enviadas acessando o link:\n${docUrl}\n`;
  }

  msg += `\n_Que Deus abençoe!_ 🙏✨`;
  return msg;
}

function montarMensagemPreparacaoLimpeza({
  faixas = [],
  horarioPreparacaoLimpeza = "",
  horarioTotal = "",
} = {}) {
  let faixa = null;
  if (Array.isArray(faixas) && faixas.length > 0) {
    faixa = faixas[0].faixa;
  }
  let textoHorario = "";
  if (faixa && faixa.inicio && faixa.fim) {
    textoHorario = `A preparação do evento está programada para começar às *${faixa.inicio}* e finalização e limpeza até às *${faixa.fim}*.`;
  } else if (faixa && faixa.inicio) {
    textoHorario = `A preparação do evento está programada para começar a partir das *${faixa.inicio}*.`;
  } else if (horarioTotal && !/^(não|nao|nenhum|nenhuma|nada|zero)$/i.test(String(horarioTotal).trim())) {
    const extraida = extrairFaixaHorarioTexto(String(horarioTotal));
    if (extraida && extraida.inicio && extraida.fim) {
      textoHorario = `A preparação do evento está programada para começar às *${extraida.inicio}* e finalização e limpeza até às *${extraida.fim}*.`;
    } else if (extraida && extraida.inicio) {
      textoHorario = `A preparação do evento está programada para começar a partir das *${extraida.inicio}*.`;
    } else {
      textoHorario = `A preparação do evento está programada para: *${String(horarioTotal).trim()}*.`;
    }
  } else if (horarioPreparacaoLimpeza) {
    const extraida = extrairFaixaHorarioTexto(horarioPreparacaoLimpeza);
    if (extraida && extraida.inicio && extraida.fim) {
      textoHorario = `A preparação do evento está programada para começar às *${extraida.inicio}* e finalização e limpeza até às *${extraida.fim}*.`;
    } else if (extraida && extraida.inicio) {
      textoHorario = `A preparação do evento está programada para começar a partir das *${extraida.inicio}*.`;
    } else {
      textoHorario = `A preparação do evento está programada para: *${horarioPreparacaoLimpeza}*.`;
    }
  }

  if (!textoHorario) return "";

  return (
    `🧹 *Preparação e Limpeza do Salão*\n\n` +
    `${textoHorario}\n\n` +
    `Lembrando que o salão e as dependências da igreja devem ser entregues após o evento nas mesmas condições em que foram encontrados (organização das cadeiras, lixo recolhido e limpeza geral). 🙏✨`
  );
}


function montarMensagemLembreteMultimidia({
  evento = "",
  departamento = "",
  dataEvento = "",
  horario = "",
  local = "",
  dataDivulgacao = "",
  diasRestantes = 5,
  nomeLider = "",
  telefoneLider = "",
  tema = "",
  versiculo = "",
  cores = "",
  midias = "",
  canais = "",
  docUrl = "",
} = {}) {
  const dataEventoBr = formatarDataBrasil(dataEvento);
  const dataDivulgacaoBr = formatarDataBrasil(dataDivulgacao);

  let msg =
    `📢 *LEMBRETE DE DIVULGAÇÃO - MULTIMÍDIAS*\n\n` +
    `Faltam *${diasRestantes} dias* para a data máxima de início da divulgação do evento!\n\n` +
    `📅 *Evento:* ${evento}\n`;

  if (departamento) {
    msg += `🏢 *Departamento:* ${departamento}\n`;
  }
  if (dataEventoBr) {
    msg += `📆 *Data do Evento:* ${dataEventoBr}\n`;
  }
  if (horario) {
    msg += `⏰ *Horário:* ${horario}\n`;
  }
  if (local) {
    msg += `📍 *Local:* ${local}\n`;
  }
  if (dataDivulgacaoBr) {
    msg += `🗓️ *Data Limite para Iniciar Divulgação:* ${dataDivulgacaoBr}\n`;
  }
  if (nomeLider) {
    msg += `👤 *Líder Responsável:* ${nomeLider}${telefoneLider ? ` (${telefoneLider})` : ""}\n`;
  }

  if (tema) msg += `✨ *Tema:* ${tema}\n`;
  if (versiculo) msg += `📖 *Versículo Base:* ${versiculo}\n`;
  if (cores) msg += `🎨 *Cores/Identidade Visual:* ${cores}\n`;
  if (midias) msg += `📱 *Mídias Solicitadas:* ${midias}\n`;
  if (canais) msg += `📢 *Canais / Prazo da Arte:* ${canais}\n`;

  if (docUrl) {
    msg += `\n📄 *Documento Oficial (Google Docs):*\n${docUrl}\n`;
  }

  msg += `\n_Equipe de Multimídia, favor verificar o alinhamento das publicações e materiais de divulgação!_ 🙏✨`;
  return msg;
}

function buscarLembreteEnviado(eventoId, tipo) {
  try {
    return db.prepare("SELECT * FROM lembretes_enviados WHERE eventoId = ? AND tipo = ?").get(eventoId, tipo);
  } catch (err) {
    console.error("[Lembretes] Erro ao consultar lembrete enviado:", err.message);
    return null;
  }
}

function registrarLembreteEnviado(eventoId, tipo, destinatario) {
  try {
    const agora = new Date().toISOString();
    const info = db.prepare(`
      INSERT OR IGNORE INTO lembretes_enviados (eventoId, tipo, destinatario, enviadoEm)
      VALUES (?, ?, ?, ?)
    `).run(eventoId, tipo, destinatario, agora);
    try { db.exec("PRAGMA wal_checkpoint(PASSIVE);"); } catch (_) { }
    return info.changes > 0;
  } catch (err) {
    console.error("[Lembretes] Erro ao registrar lembrete enviado:", err.message);
    return false;
  }
}

function registrarLembreteAguardandoResposta({
  telefone,
  eventoId = "",
  eventoNome = "",
  tipoLembrete = "evento",
  dataEvento = "",
  horarioEvento = "",
  departamento = "",
  docUrl = "",
  destinatarioNome = "",
} = {}) {
  if (!telefone) return false;
  try {
    const telLimpo = String(telefone).replace(/\D/g, "");
    const agora = new Date().toISOString();
    db.prepare(`
      INSERT INTO lembretes_aguardando_resposta 
        (telefone, eventoId, eventoNome, tipoLembrete, dataEvento, horarioEvento, departamento, docUrl, destinatarioNome, criadoEm)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(telefone) DO UPDATE SET
        eventoId = excluded.eventoId,
        eventoNome = excluded.eventoNome,
        tipoLembrete = excluded.tipoLembrete,
        dataEvento = excluded.dataEvento,
        horarioEvento = excluded.horarioEvento,
        departamento = excluded.departamento,
        docUrl = excluded.docUrl,
        destinatarioNome = excluded.destinatarioNome,
        criadoEm = excluded.criadoEm
    `).run(telLimpo, eventoId, eventoNome, tipoLembrete, dataEvento, horarioEvento, departamento, docUrl, destinatarioNome, agora);
    return true;
  } catch (err) {
    console.error("[Lembretes] Erro ao registrar lembrete aguardando resposta:", err.message);
    return false;
  }
}

function isDataEventoPassada(dataEventoStr) {
  if (!dataEventoStr) return false;
  try {
    const moment = require("moment-timezone");
    const hoje = moment.tz("America/Sao_Paulo").startOf("day");
    let d = null;
    const str = String(dataEventoStr).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
      d = moment.tz(str.slice(0, 10), "YYYY-MM-DD", "America/Sao_Paulo");
    } else if (/^\d{2}\/\d{2}\/\d{4}/.test(str)) {
      d = moment.tz(str.slice(0, 10), "DD/MM/YYYY", "America/Sao_Paulo");
    } else if (/^\d{2}\/\d{2}/.test(str)) {
      const ano = hoje.year();
      d = moment.tz(`${str.slice(0, 5)}/${ano}`, "DD/MM/YYYY", "America/Sao_Paulo");
    }
    if (d && d.isValid()) {
      return d.isBefore(hoje, "day"); // No dia seguinte ao evento já é passado
    }
  } catch (_) { }
  return false;
}

function limparLembretesEventosPassados() {
  try {
    const rows = db.prepare("SELECT telefone, dataEvento FROM lembretes_aguardando_resposta").all();
    let removidos = 0;
    for (const r of rows) {
      if (isDataEventoPassada(r.dataEvento)) {
        removerLembreteAguardandoResposta(r.telefone);
        removidos++;
      }
    }
    if (removidos > 0) {
      console.log(`[Lembretes] Limpeza automática: ${removidos} lembrete(s) de evento(s) encerrado(s) removido(s).`);
    }
    return removidos;
  } catch (err) {
    console.error("[Lembretes] Erro ao limpar lembretes de eventos passados:", err.message);
    return 0;
  }
}

function buscarLembreteAguardandoResposta(telefone) {
  if (!telefone) return null;
  try {
    const telLimpo = String(telefone).replace(/\D/g, "");
    let row = db.prepare("SELECT * FROM lembretes_aguardando_resposta WHERE telefone = ?").get(telLimpo);
    if (!row && telLimpo.length >= 8) {
      const sufixo = telLimpo.slice(-8);
      const rows = db.prepare("SELECT * FROM lembretes_aguardando_resposta WHERE telefone LIKE '%' || ?").all(sufixo);
      if (rows && rows.length > 0) row = rows[0];
    }
    if (row) {
      // Se o evento já passou (no dia seguinte ou depois), apaga automaticamente
      if (isDataEventoPassada(row.dataEvento)) {
        removerLembreteAguardandoResposta(row.telefone);
        return null;
      }
      return row;
    }
    return null;
  } catch (err) {
    console.error("[Lembretes] Erro ao buscar lembrete aguardando resposta:", err.message);
    return null;
  }
}

function removerLembreteAguardandoResposta(telefone) {
  if (!telefone) return false;
  try {
    const telLimpo = String(telefone).replace(/\D/g, "");
    db.prepare("DELETE FROM lembretes_aguardando_resposta WHERE telefone = ?").run(telLimpo);
    if (telLimpo.length >= 8) {
      const sufixo = telLimpo.slice(-8);
      db.prepare("DELETE FROM lembretes_aguardando_resposta WHERE telefone LIKE '%' || ?").run(sufixo);
    }
    return true;
  } catch (err) {
    console.error("[Lembretes] Erro ao remover lembrete aguardando resposta:", err.message);
    return false;
  }
}

function obterUltimaExecucaoRotina(nome) {
  try {
    const row = db.prepare("SELECT ultimaData FROM rotinas_executadas WHERE nome = ?").get(nome);
    return row ? row.ultimaData : null;
  } catch (err) {
    console.error(`[Lembretes] Erro ao consultar execucao da rotina ${nome}:`, err.message);
    return null;
  }
}

function registrarExecucaoRotina(nome, dataRef) {
  try {
    const agora = new Date().toISOString();
    const dataStr = dataRef || agora.slice(0, 10);
    db.prepare(`
      INSERT INTO rotinas_executadas (nome, ultimaData, executadoEm)
      VALUES (?, ?, ?)
      ON CONFLICT(nome) DO UPDATE SET ultimaData = excluded.ultimaData, executadoEm = excluded.executadoEm
    `).run(nome, dataStr, agora);
    return true;
  } catch (err) {
    console.error(`[Lembretes] Erro ao registrar execucao da rotina ${nome}:`, err.message);
    return false;
  }
}

async function processarLembretesEventos({
  client,
  buscarEventos,
  agendasParaLer = [],
  diasAntecedencia = 7,
  dataBase = new Date(),
  notificarSecretariaFn = notificarSecretaria,
  etapas = null,
  fetchFn = globalThis.fetch,
  forcar = false,
} = {}) {
  if (!buscarEventos || typeof buscarEventos !== "function") {
    console.log("[Lembretes] buscarEventos não fornecido.");
    return { processados: 0, enviados: 0 };
  }

  const targetDate = new Date(dataBase);
  targetDate.setDate(targetDate.getDate() + diasAntecedencia);

  const ano = targetDate.getFullYear();
  const mes = String(targetDate.getMonth() + 1).padStart(2, "0");
  const dia = String(targetDate.getDate()).padStart(2, "0");
  const dataAlvoStr = `${ano}-${mes}-${dia}`;

  // Busca janela das 00:00:00 até 23:59:59 do dia alvo
  const inicioDia = new Date(ano, targetDate.getMonth(), targetDate.getDate(), 0, 0, 0).toISOString();
  const fimDia = new Date(ano, targetDate.getMonth(), targetDate.getDate(), 23, 59, 59).toISOString();

  console.log(`[Lembretes] Verificando eventos para lembrete de ${diasAntecedencia} dias em ${dataAlvoStr}...`);

  let eventos = [];
  try {
    eventos = await buscarEventos(inicioDia, fimDia);
  } catch (err) {
    console.error("[Lembretes] Erro ao buscar eventos para lembretes:", err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }

  if (!Array.isArray(eventos) || eventos.length === 0) {
    console.log(`[Lembretes] Nenhum evento encontrado para o dia ${dataAlvoStr}.`);
    return { processados: 0, enviados: 0 };
  }

  // Unifica blocos de preparação e limpeza com os eventos principais correspondentes
  if (typeof unificarEventosPreparacaoLimpeza === "function") {
    eventos = unificarEventosPreparacaoLimpeza(eventos);
  }

  // Deduplicação rigorosa de eventos vindos de múltiplas agendas (ex: evento constando em mais de uma agenda)
  const eventosUnicos = [];
  const chavesEventosVistos = new Set();
  for (const ev of eventos) {
    if (!ev) continue;
    const isReuniaoEv = ehReuniao(ev);
    const isPastoralEv = ehAtendimentoPastoral(ev);
    const titNorm = normalizarChaveLembrete(
      (ev.summary || "").replace(/\s*-\s*Sess[ãa]o\s*\d+/i, "").replace(/\s*\(Sess[ãa]o\s*\d+\)/i, "").trim()
    );
    const stRaw = ev.start?.dateTime || ev.start?.date || "";
    let dataInicioCanon = stRaw;
    try {
      if (stRaw) {
        const mSt = moment.tz(stRaw, "America/Sao_Paulo");
        if (mSt.isValid()) {
          dataInicioCanon = mSt.format("YYYY-MM-DD");
        }
      }
    } catch (_) {}
    const tipoChave = isReuniaoEv ? "reuniao" : isPastoralEv ? "pastoral" : "evento";
    // Chave única por tipo + título normalizado + data em São Paulo (impede duplicatas entre agendas ou fusos UTC/-03:00)
    const chaveSemId = `${tipoChave}_${titNorm}_${dataInicioCanon}`;
    if (chavesEventosVistos.has(chaveSemId) || (ev.id && chavesEventosVistos.has(ev.id))) {
      console.log(`[Lembretes] Evento duplicado ignorado entre agendas: "${ev.summary}" (${dataInicioCanon}).`);
      continue;
    }
    if (ev.id) chavesEventosVistos.add(ev.id);
    chavesEventosVistos.add(chaveSemId);
    eventosUnicos.push(ev);
  }
  eventos = eventosUnicos;

  let totalEnviados = 0;
  const tipoLembrete = `${diasAntecedencia}_dias_antes`;

  for (const ev of eventos) {
    const isEnsaio = ehEnsaio(ev);
    if (isEnsaio) {
      // Ensaios não devem receber mensagens de confirmação
      continue;
    }

    const infoPrep = identificarInfoPreparacaoLimpeza ? identificarInfoPreparacaoLimpeza(ev) : { isPrep: false };
    if (infoPrep.isPrep) {
      // Blocos de preparação/decoração não devem gerar lembretes isolados (já unificados com o principal)
      continue;
    }

    const isReuniao = ehReuniao(ev);
    const isPastoral = ehAtendimentoPastoral(ev);

    // Reunião e Atendimento Pastoral: mande 1 dia antes (diasAntecedencia === 1).
    // Eventos no geral: mande com a antecedência configurada (padrão 5 dias).
    if (diasAntecedencia !== 1 && (isReuniao || isPastoral)) {
      continue;
    }
    if (diasAntecedencia === 1 && !isReuniao && !isPastoral) {
      continue;
    }

    const datasInfo = extrairDatasEvento(ev);
    const primeiroDia = datasInfo.primeiroDia;
    const ehMultiplosDias = datasInfo.ehMultiplosDias;

    const ehTreinamento = /treinamento|curso|capacita[çc][ãa]o|escola\s+b[íi]blica/i.test(ev.summary || "") ||
      /treinamento|curso/i.test(ev.description || "") ||
      ev.tipo === 'treinamento';

    // Regra específica para Treinamento / Curso:
    // O líder NÃO precisa do lembrete de 5 dias em todas as sessões, APENAS na primeira sessão!
    if (ehTreinamento && diasAntecedencia > 1) {
      const matchSessao = (ev.summary || "").match(/(?:Sess[ãa]o|M[óo]dulo|Etapa)\s*(\d+)/i);
      if (matchSessao && parseInt(matchSessao[1], 10) > 1) {
        console.log(`[Lembretes] Treinamento "${ev.summary}" (Sessão ${matchSessao[1]}) ignorado para lembrete de ${diasAntecedencia} dias (lembrete de antecedência enviado apenas na 1ª sessão).`);
        continue;
      }
      if (ehMultiplosDias && primeiroDia && primeiroDia !== dataAlvoStr) {
        console.log(`[Lembretes] Treinamento "${ev.summary}" ignorado para ${dataAlvoStr} (lembrete de ${diasAntecedencia} dias conta apenas pelo 1º dia: ${primeiroDia}).`);
        continue;
      }
    }

    // Para eventos com mais de 1 dia o dia do lembrete conta como o primeiro e somente esse:
    // Se a data que dispararia o lembrete (dataAlvoStr) não for o primeiro dia do evento, ignora!
    if (ehMultiplosDias && primeiroDia && primeiroDia !== dataAlvoStr) {
      console.log(`[Lembretes] Evento com mais de 1 dia "${ev.summary}" ignorado para ${dataAlvoStr} (o lembrete conta apenas pelo 1º dia: ${primeiroDia}).`);
      continue;
    }
    if (primeiroDia && primeiroDia !== dataAlvoStr) {
      continue;
    }

    const titulo = ev.summary || "Evento";
    const tituloBase = titulo.replace(/\s*-\s*Sess[ãa]o\s*\d+/i, "").replace(/\s*\(Sess[ãa]o\s*\d+\)/i, "").trim();
    const eventoId = ev.id || `${tituloBase}_${primeiroDia || dataAlvoStr}`;
    const jaEnviado = buscarLembreteEnviado(eventoId, tipoLembrete);
    if (jaEnviado) {
      continue;
    }

    const horario = formatarHoraBrasil(ev.start?.dateTime);
    const dataEv = datasInfo.dataExibicao || (ev.start?.dateTime ? ev.start.dateTime.split("T")[0] : (ev.start?.date || dataAlvoStr));
    const local = ev.location || "";

    // 1. Tenta buscar formulário no banco SQLite
    let form = obterFormularioEvento(titulo);
    if (!form && tituloBase !== titulo) {
      form = obterFormularioEvento(tituloBase);
    }
    const itensADefinir = extrairItensADefinirFormulario(form?.payload);
    const destinatarios = [];

    const telResponsavelForm = form?.payload?.responsavel_telefone || form?.payload?.telefone_lider || form?.solicitanteId;
    const nomeResponsavelForm = form?.payload?.responsavel_nome || form?.payload?.nome_lider || form?.payload?.nomeSolicitante || "";

    if (form && telResponsavelForm) {
      const user = obterUsuarioPorTelefone(telResponsavelForm);
      const nomeLider = user?.nome || nomeResponsavelForm || "";
      destinatarios.push({
        telefone: telResponsavelForm,
        nome: nomeLider,
        docUrl: form.docUrl || "",
        departamento: form.departamento || "",
      });
    }

    // Se não encontrou pelo formulário, tenta extrair da descrição do evento (ex: "Responsável: Fulano\nTelefone Responsável: 5511...")
    if (destinatarios.length === 0 && ev.description) {
      let solicitanteDesc = "";
      let telSolicitanteDesc = "";
      const matchSol = ev.description.match(/(?:Respons[áa]vel|Solicitante)\s*:\s*([^\n\r]+)/i);
      if (matchSol) solicitanteDesc = matchSol[1].trim();
      const matchTel = ev.description.match(/(?:Telefone\s*(?:Respons[áa]vel|Solicitante)?|Tel(?:efone)?)\s*:\s*([^\n\r]+)/i);
      if (matchTel) telSolicitanteDesc = matchTel[1].trim().replace(/\D/g, "");

      if (telSolicitanteDesc) {
        const user = obterUsuarioPorTelefone(telSolicitanteDesc);
        const nomeLider = user?.nome || solicitanteDesc || "";
        destinatarios.push({
          telefone: telSolicitanteDesc,
          nome: nomeLider,
          docUrl: form?.docUrl || "",
          departamento: form?.departamento || "",
        });
      }
    }

    const foiAgendadoPeloBot = Boolean(form) || /agendado via bot/i.test(ev.description || "");

    let discipulo = "";
    if (isPastoral) {
      const matchDiscDesc = (ev.description || "").match(/Disc[ií]pulo\s*:\s*([^\n\r]+)/i);
      if (matchDiscDesc) {
        discipulo = matchDiscDesc[1].trim();
      } else {
        discipulo = titulo
          .replace(/atendimento pastoral\s*[-–:]*\s*/i, "")
          .replace(/atendimento\s*[-–:]*\s*/i, "")
          .replace(/\(pr\.?[^)]*\)/i, "")
          .replace(/\(pastor[^)]*\)/i, "")
          .trim();
      }
    }

    // 2. Se for Atendimento Pastoral: a confirmação DEVE ser mandada pro pastor que o marcou e NUNCA no grupo
    if (destinatarios.length === 0 && isPastoral) {
      const desc = ev.description || "";

      // a) Busca no banco agendamentos_pastorais pelo ID do evento ou nome do discípulo
      const agendamento = buscarPastorAgendamento(ev.id, discipulo);
      if (agendamento && agendamento.pastorTelefone) {
        destinatarios.push({
          telefone: agendamento.pastorTelefone,
          nome: agendamento.pastorNome || "",
          docUrl: "",
          departamento: "Atendimento Pastoral",
        });
      }

      // b) Tenta extrair telefone do pastor na descrição do evento (ex: "Telefone Pastor: 5511...", "Pastor: Gabriel (5511...)")
      if (destinatarios.length === 0) {
        const matchTelPastor = desc.match(/(?:Telefone\s*Pastor|Pastor(?:\s*Respons[aá]vel)?)[^0-9]*((?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?9\d{4}[-\s]?\d{4})/i)
          || desc.match(/(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?9\d{4}[-\s]?\d{4}/);
        if (matchTelPastor) {
          destinatarios.push({
            telefone: matchTelPastor[1] || matchTelPastor[0],
            nome: "",
            docUrl: "",
            departamento: "Atendimento Pastoral",
          });
        }
      }

      // c) Tenta extrair nome do pastor na descrição ou no título e buscar em líderes/usuários
      if (destinatarios.length === 0) {
        const matchNomePastor = desc.match(/(?:Pastor|Pr\.?)\s*:\s*([^\n\r,]+)/i)
          || titulo.match(/(?:Pastor|Pr\.?)\s*([^\n\r,\)\-]+)/i);
        if (matchNomePastor) {
          const nomePastor = matchNomePastor[1].trim();
          try {
            const pastorRow = db.prepare("SELECT * FROM lideres WHERE LOWER(nome) LIKE '%' || LOWER(?) || '%'").get(nomePastor);
            if (pastorRow && pastorRow.telefone) {
              destinatarios.push({
                telefone: pastorRow.telefone,
                nome: pastorRow.nome,
                docUrl: "",
                departamento: "Atendimento Pastoral",
              });
            }
          } catch (e) { }
        }
      }

      // d) Se ainda assim não encontrou o pastor que marcou, envia para os pastores cadastrados no sistema (direto no privado, NUNCA no grupo!)
      if (destinatarios.length === 0) {
        try {
          const pastores = db.prepare("SELECT * FROM lideres WHERE LOWER(cargos) LIKE '%pastor%'").all();
          for (const p of pastores) {
            if (p.telefone) {
              destinatarios.push({
                telefone: p.telefone,
                nome: p.nome,
                docUrl: "",
                departamento: "Atendimento Pastoral",
              });
            }
          }
        } catch (e) { }
      }
    }

    // 3. Se não encontrou formulário ou solicitante, E O EVENTO NÃO FOI AGENDADO PELO BOT:
    // O bot só notifica o líder do departamento quando o evento foi agendado diretamente no Google Calendar sem passar pelo bot.
    if (destinatarios.length === 0 && !foiAgendadoPeloBot && !isPastoral) {
      let depto = "";
      if (ev.calendarId && agendasParaLer.length > 0) {
        const redeEncontrada = REDES.find((r) => agendasParaLer[r.agendaIndex] === ev.calendarId);
        if (redeEncontrada) {
          depto = redeEncontrada.nome;
        }
      }
      if (!depto) {
        const redePorNome = REDES.find((r) =>
          r.palavrasChave.some((p) => titulo.toLowerCase().includes(p)) ||
          titulo.toLowerCase().includes(r.nome.toLowerCase())
        );
        if (redePorNome) {
          depto = redePorNome.nome;
        }
      }

      if (depto) {
        const lideresDoDepto = obterLideresPorDepartamento(depto);
        for (const lid of lideresDoDepto) {
          destinatarios.push({
            telefone: lid.telefone,
            nome: lid.nome,
            docUrl: "",
            departamento: depto,
          });
        }
      }
    }

    // Deduplica destinatários pelo telefone para nunca enviar 2x para a mesma pessoa no mesmo evento
    const destinatariosUnicos = [];
    const telefonesVistos = new Set();
    for (const dest of destinatarios) {
      const telLimpo = String(dest.telefone || "").replace(/\D/g, "");
      if (!telLimpo || telefonesVistos.has(telLimpo)) continue;
      telefonesVistos.add(telLimpo);
      destinatariosUnicos.push({ ...dest, telefone: telLimpo });
    }

    if (destinatariosUnicos.length === 0) {
      console.log(`[Lembretes] Nenhum líder ou responsável identificado para o evento: "${titulo}".`);
      continue;
    }

    for (const dest of destinatariosUnicos) {
      // Bloqueio explícito: confirmação de atendimento pastoral NUNCA deve ser enviada para grupos
      const telDest = String(dest.telefone || "");
      if (isPastoral && telDest.includes("@g.us")) {
        console.warn(`[Lembretes] Bloqueado envio de confirmação de atendimento pastoral para grupo (${telDest}). Deve ser apenas para o pastor no privado.`);
        continue;
      }

      const tipoRemoto = isPastoral
        ? "lembrete_atendimento_pastoral_1_dia"
        : (isReuniao ? "lembrete_reuniao_1_dia" : `lembrete_evento_${diasAntecedencia}_dias`);
      const telLimpoDest = telDest.replace(/\D/g, "");
      const destRemoto = `${dest.nome || "Líder"} (${telLimpoDest || telDest}) - ${eventoId}`;
      const periodoRemoto = dataAlvoStr;

      // Proteção de memória e banco de dados para TODOS os tipos de lembrete (eventos 5d/3d, reuniões 1d, atendimentos 1d)
      const tituloCanon = normalizarChaveLembrete(tituloBase);
      const chaveMemoria = `${tipoRemoto}_${telLimpoDest}_${dataAlvoStr}_${tituloCanon}`;
      const chaveCanonicaDb = `canon_${tituloCanon}_${dataAlvoStr}_${telLimpoDest}`;
      const chaveMemoriaCanon = `${tipoLembrete}_${chaveCanonicaDb}`;

      if (!forcar && (lembretesEnviadosMemoria.has(chaveMemoria) || lembretesEnviadosMemoria.has(chaveMemoriaCanon))) {
        console.log(`[Lembretes] Lembrete para ${dest.nome} (${telLimpoDest}) já enviado nesta execução (memória: ${chaveMemoria}). Ignorando envio.`);
        continue;
      }

      // Verificação rigorosa no banco local (SQLite) para QUALQUER tipo de evento/reunião/atendimento
      if (!forcar) {
        try {
          const jaEnviadoCanon = db.prepare(`
            SELECT id FROM lembretes_enviados
            WHERE (eventoId = ? AND (tipo = ? OR tipo = ?))
               OR (destinatario = ? AND (tipo = ? OR tipo = ?) AND (eventoId = ? OR eventoId = ?))
          `).get(chaveCanonicaDb, tipoLembrete, tipoRemoto, telLimpoDest, tipoLembrete, tipoRemoto, eventoId, chaveCanonicaDb);
          if (jaEnviadoCanon) {
            console.log(`[Lembretes] Lembrete (${tipoLembrete}) já enviado anteriormente para ${dest.nome} (${telLimpoDest}) sobre "${titulo}" em ${dataAlvoStr} (SQLite). Ignorando duplicata.`);
            lembretesEnviadosMemoria.add(chaveMemoria);
            lembretesEnviadosMemoria.add(chaveMemoriaCanon);
            continue;
          }
          if (isReuniao || isPastoral) {
            const jaEnviadoDest = db.prepare(`
              SELECT id FROM lembretes_enviados
              WHERE destinatario = ?
                AND (tipo = ? OR tipo = ?)
                AND (eventoId = ? OR eventoId LIKE '%' || ?)
            `).get(telLimpoDest, tipoLembrete, tipoRemoto, eventoId, dataAlvoStr);
            if (jaEnviadoDest) {
              console.log(`[Lembretes] Lembrete de reunião/atendimento já enviado anteriormente para ${dest.nome} (${telLimpoDest}) em ${dataAlvoStr}. Ignorando duplicata.`);
              lembretesEnviadosMemoria.add(chaveMemoria);
              lembretesEnviadosMemoria.add(chaveMemoriaCanon);
              continue;
            }
          }
        } catch (_) { }
      }

      // Reserva imediatamente em memória ANTES dos awaits assíncronos para impedir condição de corrida (race condition)
      lembretesEnviadosMemoria.add(chaveMemoria);
      lembretesEnviadosMemoria.add(chaveMemoriaCanon);

      if (!forcar) {
        const remotoEnviado = await verificarEnvioRemoto({
          tipo: tipoRemoto,
          destinatario: destRemoto,
          periodo: periodoRemoto,
          fetchFn,
        });

        if (remotoEnviado === true) {
          console.log(`[Lembretes] ${tipoRemoto} para ${destRemoto} (${periodoRemoto}) já enviado anteriormente (verificado na planilha). Ignorando envio.`);
          registrarLembreteEnviado(chaveCanonicaDb, tipoLembrete, telLimpoDest);
          registrarLembreteEnviado(eventoId, tipoLembrete, dest.telefone);
          if (tipoRemoto && tipoRemoto !== tipoLembrete) {
            registrarLembreteEnviado(eventoId, tipoRemoto, dest.telefone);
          }
          continue;
        }

        // Reserva atômica no SQLite ANTES de enviar no WhatsApp: se outra execução inseriu simultaneamente, aborta envio!
        const reservouNoBanco = registrarLembreteEnviado(chaveCanonicaDb, tipoLembrete, telLimpoDest);
        if (!reservouNoBanco) {
          console.log(`[Lembretes] Reserva atômica SQLite detectou envio simultâneo de ${tipoLembrete} para ${dest.nome} (${telLimpoDest}) em "${titulo}". Ignorando duplicata.`);
          continue;
        }
      }

      let msg = "";
      if (isPastoral) {
        msg = montarMensagemConfirmacaoAtendimento({
          nome: dest.nome,
          horario,
          data: dataEv,
          discipulo,
        });
      } else if (isReuniao) {
        msg = montarMensagemConfirmacaoReuniao({
          nome: dest.nome,
          reuniao: titulo,
          horario,
          data: dataEv,
        });
      } else {
        msg = montarMensagemLembrete({
          nomeLider: dest.nome,
          evento: titulo,
          data: dataEv,
          horario,
          local,
          departamento: dest.departamento,
          docUrl: diasAntecedencia === 5 ? dest.docUrl : "",
          diasRestantes: diasAntecedencia,
          itensADefinir,
        });
      }

      const jid = formatarJidWhatsApp(dest.telefone);
      let enviouOk = false;
      if (client && typeof client.sendMessage === "function") {
        try {
          await client.sendMessage(jid, msg);
          console.log(`[Lembretes] Lembrete de ${diasAntecedencia} dias enviado para ${dest.nome} (${dest.telefone}) sobre "${titulo}".`);
          totalEnviados++;
          enviouOk = true;
        } catch (errSend) {
          console.error(`[Lembretes] Falha ao enviar mensagem para ${dest.telefone}:`, errSend.message);
          // Libera a trava se o envio falhou antes de entregar
          lembretesEnviadosMemoria.delete(chaveMemoria);
          lembretesEnviadosMemoria.delete(chaveMemoriaCanon);
          try {
            db.prepare("DELETE FROM lembretes_enviados WHERE eventoId = ? AND tipo = ?").run(chaveCanonicaDb, tipoLembrete);
          } catch (_) { }
        }
      } else {
        console.log(`[Lembretes] [Simulação] Mensagem para ${dest.telefone} sobre "${titulo}":\n${msg}`);
        totalEnviados++;
        enviouOk = true;
      }

      if (!enviouOk) {
        continue;
      }

      // Envia aviso separado de preparação e limpeza do salão se houver horários definidos
      if (!isPastoral && !isReuniao) {
        const msgPrep = montarMensagemPreparacaoLimpeza({
          faixas: ev._faixasPrep,
          horarioPreparacaoLimpeza: ev.horarioPreparacaoLimpeza,
          horarioTotal: form?.payload?.horario_total,
        });
        if (msgPrep) {
          if (client && typeof client.sendMessage === "function") {
            try {
              await client.sendMessage(jid, msgPrep);
              console.log(`[Lembretes] Mensagem de preparação enviada para ${dest.nome} (${dest.telefone}) sobre "${titulo}".`);
            } catch (errPrep) {
              console.error(`[Lembretes] Falha ao enviar mensagem de preparação para ${dest.telefone}:`, errPrep.message);
            }
          } else {
            console.log(`[Lembretes] [Simulação] Mensagem de preparação para ${dest.telefone} sobre "${titulo}":\n${msgPrep}`);
          }
        }
      }
      registrarLembreteEnviado(chaveCanonicaDb, tipoLembrete, telLimpoDest);
      registrarLembreteEnviado(eventoId, tipoLembrete, dest.telefone);
      if (tipoRemoto && tipoRemoto !== tipoLembrete) {
        registrarLembreteEnviado(eventoId, tipoRemoto, dest.telefone);
        registrarLembreteEnviado(chaveCanonicaDb, tipoRemoto, telLimpoDest);
      }

      await registrarEnvioRemoto({
        tipo: tipoRemoto,
        destinatario: destRemoto,
        periodo: periodoRemoto,
        detalhes: {
          evento: titulo,
          dataEvento: dataEv,
          horario,
          diasAntecedencia,
        },
        fetchFn,
      });

      // Deixa o bot aberto para receber mensagens do líder/responsável
      const telLimpo = String(dest.telefone || "").replace(/\D/g, "");
      const destJid = formatarJidWhatsApp(dest.telefone);
      const tipoFluxo = isPastoral ? "atendimento" : (isReuniao ? "reuniao" : "evento");

      const dadosEspera = {
        telefone: telLimpo,
        eventoId,
        eventoNome: titulo,
        tipoLembrete: tipoFluxo,
        dataEvento: dataEv,
        horarioEvento: horario,
        departamento: dest.departamento || "",
        docUrl: dest.docUrl || "",
        destinatarioNome: dest.nome || "",
      };

      registrarLembreteAguardandoResposta(dadosEspera);

      if (etapas && typeof etapas === "object") {
        const infoEtapa = {
          fluxo: "resposta_lembrete",
          etapa: "aguardando_resposta",
          ...dadosEspera,
        };
        etapas[destJid] = infoEtapa;
        etapas[telLimpo] = infoEtapa;
      }

      // Notifica secretaria sobre lembretes enviados aos líderes (eventos e reuniões - pastoral NUNCA vai para grupo)
      if (!isPastoral && notificarSecretariaFn && typeof notificarSecretariaFn === "function") {
        const tipoDesc = isReuniao ? "Reunião" : "Evento";
        const formAviso = (diasAntecedencia === 5 && dest.docUrl) ? `\n📄 *Formulário Anexado:* ${dest.docUrl}` : "";
        const msgSecretaria =
          `📋 *Aviso à Secretaria - Lembrete de ${tipoDesc}*\n\n` +
          `Lembrete de *${diasAntecedencia} dias* enviado ao líder *${dest.nome || "Líder"}* (${dest.telefone}) sobre o evento *${titulo}* (${dataEv}${horario ? ' às ' + horario : ''}).${formAviso}\n` +
          `Aguardando retorno do líder.`;
        try {
          await notificarSecretariaFn(client, msgSecretaria);
        } catch (errSec) {
          console.error(`[Lembretes] Falha ao enviar aviso do lembrete para secretaria:`, errSec.message);
        }
      }
    }
  }

  return { processados: eventos.length, enviados: totalEnviados };
}

/**
 * Processa formulários de eventos salvos no banco e envia lembretes para o grupo MULTIMÍDIAS
 * 5 dias e 3 dias antes da data máxima para início da divulgação.
 */
async function processarLembretesDivulgacaoMultimidia({
  client,
  diasAntecedencia = 7,
  dataBase = new Date(),
  notificarFn = notificarMultimidia,
  fetchFn = globalThis.fetch,
  forcar = false,
} = {}) {
  const targetDate = new Date(dataBase);
  targetDate.setDate(targetDate.getDate() + diasAntecedencia);

  const ano = targetDate.getFullYear();
  const mes = String(targetDate.getMonth() + 1).padStart(2, "0");
  const dia = String(targetDate.getDate()).padStart(2, "0");
  const dataAlvoIso = `${ano}-${mes}-${dia}`;
  const dataAlvoBr = `${dia}/${mes}/${ano}`;

  console.log(`[Multimídia] Verificando eventos para início de divulgação (${diasAntecedencia} dias) em ${dataAlvoIso}...`);

  let rows = [];
  try {
    rows = db.prepare(`
      SELECT * FROM formularios_eventos
      WHERE dataMaximaDivulgacao IS NOT NULL
        AND (dataMaximaDivulgacao = ? OR dataMaximaDivulgacao = ?)
    `).all(dataAlvoIso, dataAlvoBr);
  } catch (err) {
    console.error("[Multimídia] Erro ao consultar formulários de eventos para divulgação:", err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    console.log(`[Multimídia] Nenhum evento com divulgação agendada para o dia ${dataAlvoIso}.`);
    return { processados: 0, enviados: 0 };
  }

  let totalEnviados = 0;
  const tipoLembrete = `multimidia_divulgacao_${diasAntecedencia}_dias`;

  for (const row of rows) {
    const eventoId = `divulgacao_${row.evento}`;
    const jaEnviado = buscarLembreteEnviado(eventoId, tipoLembrete);
    if (jaEnviado) {
      continue;
    }

    const tipoRemoto = tipoLembrete;
    const destRemoto = `MULTIMÍDIAS (${row.evento})`;
    const periodoRemoto = dataAlvoIso;

    if (!forcar) {
      const remotoEnviado = await verificarEnvioRemoto({
        tipo: tipoRemoto,
        destinatario: destRemoto,
        periodo: periodoRemoto,
        fetchFn,
      });

      if (remotoEnviado === true) {
        console.log(`[Multimídia] ${tipoRemoto} para ${destRemoto} (${periodoRemoto}) já enviado anteriormente (planilha de logs). Ignorando envio.`);
        registrarLembreteEnviado(eventoId, tipoLembrete, "MULTIMÍDIAS");
        continue;
      }
    }

    let payload = {};
    try {
      payload = JSON.parse(row.payload || "{}");
    } catch { }

    const liderUser = row.solicitanteId ? obterUsuarioPorTelefone(row.solicitanteId) : null;
    const nomeLider = liderUser?.nome || payload.nome_lider || payload.nomeSolicitante || "";
    const telefoneLider = row.solicitanteId || "";

    const msg = montarMensagemLembreteMultimidia({
      evento: row.evento,
      departamento: row.departamento || payload.departamento,
      dataEvento: row.data || payload.data,
      horario: payload.horario_inicio_termino || (payload.horario_inicio && payload.horario_termino ? `${payload.horario_inicio} às ${payload.horario_termino}` : payload.horario_inicio),
      local: payload.local,
      dataDivulgacao: row.dataMaximaDivulgacao || dataAlvoBr,
      diasRestantes: diasAntecedencia,
      nomeLider,
      telefoneLider,
      tema: payload.tema,
      versiculo: payload.versiculo,
      cores: payload.cores || payload.paleta,
      midias: payload.midias || payload.estilo,
      canais: payload.divulgacao || payload.prazo_imagem,
      docUrl: row.docUrl || payload.docUrl,
    });

    try {
      if (typeof notificarFn === "function") {
        await notificarFn(client, msg);
        console.log(`[Multimídia] Lembrete de divulgação (${diasAntecedencia} dias) enviado sobre "${row.evento}".`);
        totalEnviados++;
      }
    } catch (errNotif) {
      console.error(`[Multimídia] Erro ao notificar grupo sobre divulgação do evento "${row.evento}":`, errNotif.message);
    }

    registrarLembreteEnviado(eventoId, tipoLembrete, "MULTIMÍDIAS");

    await registrarEnvioRemoto({
      tipo: tipoRemoto,
      destinatario: destRemoto,
      periodo: periodoRemoto,
      detalhes: {
        evento: row.evento,
        dataDivulgacao: row.dataMaximaDivulgacao || dataAlvoBr,
        diasAntecedencia,
      },
      fetchFn,
    });
  }

  return { processados: rows.length, enviados: totalEnviados };
}

/**
 * Monta o texto resumido da agenda das próximas 2 semanas para as secretárias.
 */
function montarMensagemAgendaQuinzenalSecretarias(eventos = [], dataInicio = "", dataFim = "") {
  const inicioBr = formatarDataBrasil(dataInicio);
  const fimBr = formatarDataBrasil(dataFim);

  let cabecalho =
    `🗓️ *AGENDA QUINZENAL DAS SECRETÁRIAS*\n` +
    `Período: *${inicioBr}* a *${fimBr}*\n` +
    `Acompanhamento dos eventos e programações das próximas 2 semanas.\n\n`;

  if (!Array.isArray(eventos) || eventos.length === 0) {
    return cabecalho + `_Nenhum evento agendado para as próximas duas semanas._ 🙏`;
  }

  // Unifica blocos de limpeza e preparação para não poluir a agenda com itens duplicados
  const eventosTratados = typeof unificarEventosPreparacaoLimpeza === "function"
    ? unificarEventosPreparacaoLimpeza(eventos)
    : eventos;

  // Ensaios do Epifania já são regra fixa e não precisam aparecer na agenda quinzenal das secretárias
  const eventosFiltrados = eventosTratados.filter((ev) => !ehEnsaioEpifania(ev));

  if (eventosFiltrados.length === 0) {
    return cabecalho + `_Nenhum evento agendado para as próximas duas semanas._ 🙏`;
  }

  // Ordena cronologicamente
  const ordenados = [...eventosFiltrados].sort((a, b) => {
    const timeA = new Date(a.start?.dateTime || a.start?.date || 0).getTime();
    const timeB = new Date(b.start?.dateTime || b.start?.date || 0).getTime();
    return timeA - timeB;
  });

  // Agrupa por data
  const porData = {};
  for (const ev of ordenados) {
    const rawData = ev.start?.dateTime ? ev.start.dateTime.split("T")[0] : (ev.start?.date || "A definir");
    if (!porData[rawData]) porData[rawData] = [];
    porData[rawData].push(ev);
  }

  const DIAS_SEMANA = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];

  let corpo = "";
  for (const [dataIso, evs] of Object.entries(porData)) {
    let tituloData = formatarDataBrasil(dataIso);
    try {
      const [ano, mes, dia] = dataIso.split("-").map(Number);
      const dt = new Date(ano, mes - 1, dia);
      const diaSemana = DIAS_SEMANA[dt.getDay()];
      tituloData = `📅 *${tituloData} (${diaSemana})*`;
    } catch {
      tituloData = `📅 *${tituloData}*`;
    }

    corpo += `${tituloData}\n`;
    for (const ev of evs) {
      const hora = formatarHoraBrasil(ev.start?.dateTime);
      const horaStr = hora ? ` às *${hora}*` : "";
      const localStr = ev.location ? ` | 📍 ${ev.location}` : "";
      corpo += `• *${ev.summary || "Evento"}*${horaStr}${localStr}\n`;
      if (ev.horarioPreparacaoLimpeza) {
        corpo += `  🧹 _${ev.horarioPreparacaoLimpeza}_\n`;
      }
    }
    corpo += `\n`;
  }

  corpo += `_Que tenham uma excelente e abençoada quinzena de trabalho ministerial!_ ✨🙏`;
  return cabecalho + corpo;
}

/**
 * Toda segunda-feira de manhã envia a agenda das próximas duas semanas (14 dias)
 * para Isabelly Lacerda e Gabriela Diniz (secretárias).
 */
async function processarEnvioAgendaSecretarias({
  client,
  buscarEventos,
  agendasParaLer = [],
  dataBase = new Date(),
  destinatarios = null,
  forcar = false,
  fetchFn = globalThis.fetch,
} = {}) {
  const diaSemana = dataBase.getDay(); // 0 = Domingo, 1 = Segunda
  if (!forcar && diaSemana !== 1) {
    console.log("[Lembretes:Secretaria] Hoje não é segunda-feira. Envio da agenda quinzenal ignorado.");
    return { processados: 0, enviados: 0, pulado: true, motivo: "Nao e segunda-feira" };
  }

  const ano = dataBase.getFullYear();
  const mes = String(dataBase.getMonth() + 1).padStart(2, "0");
  const dia = String(dataBase.getDate()).padStart(2, "0");
  const dataBaseStr = `${ano}-${mes}-${dia}`;
  const chaveEnvio = `agenda_quinzenal_secretarias_${dataBaseStr}`;
  const periodo = obterPeriodoSemana(dataBase);

  if (!forcar) {
    // 1. Antes de enviar a mensagem, o bot deve fazer um POST nesta URL com a action "verificar_envio", passando o "tipo" da mensagem (ex: "agenda_quinzenal") e o "periodo" (ex: semana atual, como "2026-W40").
    const remotoEnviado = await verificarEnvioRemoto({
      tipo: "agenda_quinzenal",
      destinatario: "Secretaria",
      periodo,
      fetchFn,
    });

    // 2. Se retornar "enviado: true", o bot cancela o disparo.
    if (remotoEnviado === true) {
      console.log(`[Lembretes:Secretaria] Agenda quinzenal para o período ${periodo} já enviada anteriormente (verificado na planilha de logs). Cancelando disparo.`);
      return { processados: 0, enviados: 0, pulado: true, motivo: "Ja enviado (planilha)" };
    }

    // Verifica também no banco local (SQLite) para prevenção imediata de reenvio
    const jaEnviadoLocal = buscarLembreteEnviado(chaveEnvio, "agenda_quinzenal_secretarias");
    if (jaEnviadoLocal) {
      console.log(`[Lembretes:Secretaria] Agenda quinzenal de ${dataBaseStr} já enviada anteriormente.`);
      return { processados: 0, enviados: 0, pulado: true, motivo: "Ja enviado hoje" };
    }
  }

  if (!buscarEventos || typeof buscarEventos !== "function") {
    console.log("[Lembretes:Secretaria] buscarEventos não fornecido.");
    return { processados: 0, enviados: 0 };
  }

  const inicioJanela = new Date(ano, dataBase.getMonth(), dataBase.getDate(), 0, 0, 0);
  const fimJanela = new Date(inicioJanela);
  fimJanela.setDate(fimJanela.getDate() + 14);
  fimJanela.setHours(23, 59, 59, 999);

  let eventos = [];
  try {
    eventos = await buscarEventos(inicioJanela.toISOString(), fimJanela.toISOString());
  } catch (err) {
    console.error("[Lembretes:Secretaria] Erro ao buscar eventos para agenda quinzenal:", err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }

  // Resolve as secretárias destinatárias (exclusivamente Isabelly Lacerda e Gabriela Diniz)
  let listaDest = destinatarios;
  if (!listaDest || listaDest.length === 0) {
    listaDest = [];
    try {
      const rows = db.prepare(`
        SELECT telefone, nome FROM lideres 
        WHERE LOWER(nome) LIKE '%isabelly%' 
           OR LOWER(nome) LIKE '%gabriela diniz%'
      `).all();
      for (const r of rows) {
        const nomeLower = (r.nome || "").toLowerCase();
        if (nomeLower.includes("henrique")) continue;
        if (r.telefone && !listaDest.some((d) => d.telefone === r.telefone)) {
          listaDest.push({ telefone: r.telefone, nome: r.nome });
        }
      }
    } catch (e) {
      console.error("[Lembretes:Secretaria] Erro ao consultar secretárias no banco:", e.message);
    }

    // Garante que Gabriela Diniz e Isabelly Lacerda estejam sempre na lista pelos números oficiais
    const telefonesPadrao = [
      { nome: "Gabriela Diniz", telefone: "5511942685501" },
      { nome: "Isabelly Lacerda", telefone: "5511970498716" },
    ];
    for (const padrao of telefonesPadrao) {
      const telDigitos = padrao.telefone.replace(/\D/g, "");
      const existe = listaDest.some((d) => {
        const dTel = String(d.telefone || "").replace(/\D/g, "");
        return dTel.endsWith(telDigitos.slice(-9)) || (d.nome && d.nome.toLowerCase().includes(padrao.nome.toLowerCase()));
      });
      if (!existe) {
        listaDest.push(padrao);
      }
    }

    if (process.env.SECRETARIA_TELEFONES) {
      const telsEnv = process.env.SECRETARIA_TELEFONES.split(",").map((t) => t.trim()).filter(Boolean);
      for (const t of telsEnv) {
        if (!listaDest.some((d) => d.telefone === t)) {
          listaDest.push({ telefone: t, nome: "Secretária" });
        }
      }
    }
  }

  // Sob nenhuma hipótese Gabriela Henrique deve receber a agenda de segunda-feira
  listaDest = listaDest.filter((d) => {
    const nomeLower = (d.nome || "").toLowerCase();
    return !nomeLower.includes("henrique");
  });

  if (listaDest.length === 0) {
    console.warn("[Lembretes:Secretaria] Nenhuma secretária (Isabelly / Gabriela) encontrada para envio.");
    return { processados: eventos.length, enviados: 0, aviso: "Nenhuma secretaria encontrada" };
  }

  const dataFimStr = `${fimJanela.getFullYear()}-${String(fimJanela.getMonth() + 1).padStart(2, "0")}-${String(fimJanela.getDate()).padStart(2, "0")}`;
  const mensagem = montarMensagemAgendaQuinzenalSecretarias(eventos, dataBaseStr, dataFimStr);

  let totalEnviados = 0;
  for (const dest of listaDest) {
    const jid = formatarJidWhatsApp(dest.telefone);
    if (client && typeof client.sendMessage === "function") {
      try {
        await client.sendMessage(jid, mensagem);
        console.log(`[Lembretes:Secretaria] Agenda quinzenal enviada com sucesso para ${dest.nome} (${dest.telefone})`);
        totalEnviados++;
      } catch (errSend) {
        console.error(`[Lembretes:Secretaria] Falha ao enviar agenda para ${dest.telefone}:`, errSend.message);
      }
    } else {
      console.log(`[Lembretes:Secretaria] [Simulação] Envio para ${dest.telefone}:\n${mensagem}`);
      totalEnviados++;
    }
    registrarLembreteEnviado(chaveEnvio, "agenda_quinzenal_secretarias", dest.telefone);
  }

  // 3. Se retornar "enviado: false", o bot envia a mensagem e faz um POST com a action "registrar_envio" para salvar o registo na planilha.
  if (totalEnviados > 0) {
    await registrarEnvioRemoto({
      tipo: "agenda_quinzenal",
      destinatario: "Secretaria",
      periodo,
      detalhes: {
        dataBase: dataBaseStr,
        totalEnviados,
        destinatarios: listaDest.map((d) => `${d.nome} (${d.telefone})`).join(", "),
      },
      fetchFn,
    });
  }

  return { processados: eventos.length, enviados: totalEnviados };
}

/**
 * Mensagem carinhosa de aniversário assinada pela Comunidade Cristã Curados
 */
function montarMensagemAniversario({ nome = "" } = {}) {
  const saudacao = nome ? `Olá, *${nome}*! 🎉` : "Olá! 🎉";
  return (
    `${saudacao}\n\n` +
    `Hoje é um dia muito especial e toda a nossa comunidade celebra com você! 🎂✨\n\n` +
    `Desejamos que o Senhor derrame ricas bênçãos sobre a sua vida, com muita saúde, paz, alegria e realizações neste novo ciclo que se inicia. Que a graça e o favor de Deus acompanhem cada um dos seus passos!\n\n` +
    `_\"O Senhor te abençoe e te guarde; o Senhor faça resplandecer o seu rosto sobre ti e te conceda a paz.\" (Números 6:24-26)_\n\n` +
    `Com muito carinho,\n` +
    `*Comunidade Cristã Curados* ❤️🙏`
  );
}

/**
 * Rotina diária de verificação de aniversariantes do dia.
 * Compara o dia e mês atuais com a dataNascimento de todos os membros cadastrados.
 */
async function processarAniversariantesDoDia({
  client,
  dataBase = new Date(),
  listLideresFn = null,
  notificarSecretariaFn = notificarSecretaria,
  fetchFn = globalThis.fetch,
  forcar = false,
} = {}) {
  const diaHoje = String(dataBase.getDate()).padStart(2, "0");
  const mesHoje = String(dataBase.getMonth() + 1).padStart(2, "0");
  const anoHoje = String(dataBase.getFullYear());
  const diaMesAlvo = `${diaHoje}/${mesHoje}`;
  const dataHojeIso = `${anoHoje}-${mesHoje}-${diaHoje}`;

  console.log(`[Aniversários] Verificando aniversariantes do dia (${diaMesAlvo})...`);

  let membros = [];
  try {
    if (typeof listLideresFn === "function") {
      membros = listLideresFn();
    } else {
      const { listLideres } = require("../web/lideres");
      membros = listLideres();
    }
  } catch (err) {
    console.error("[Aniversários] Erro ao buscar membros/líderes:", err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }

  if (!Array.isArray(membros) || membros.length === 0) {
    return { processados: 0, enviados: 0 };
  }

  const aniversariantes = [];
  for (const m of membros) {
    if (!m.dataNascimento || !m.telefone) continue;
    const partes = String(m.dataNascimento).trim().split("/");
    if (partes.length >= 2) {
      const d = partes[0].padStart(2, "0");
      const mMes = partes[1].padStart(2, "0");
      if (d === diaHoje && mMes === mesHoje) {
        aniversariantes.push(m);
      }
    }
  }

  if (aniversariantes.length === 0) {
    console.log(`[Aniversários] Nenhum aniversariante encontrado para ${diaMesAlvo}.`);
    return { processados: membros.length, aniversariantes: 0, enviados: 0 };
  }

  let totalEnviados = 0;
  for (const pessoa of aniversariantes) {
    const telLimpo = String(pessoa.telefone).replace(/\D/g, "");
    const eventoId = `aniversario_${telLimpo}_${anoHoje}`;
    const jaEnviado = buscarLembreteEnviado(eventoId, "aniversario");
    if (jaEnviado) {
      console.log(`[Aniversários] Parabéns já enviado este ano para ${pessoa.nome} (${pessoa.telefone}).`);
      continue;
    }

    const tipoRemoto = "aniversario";
    const destRemoto = `${pessoa.nome || "Membro"} (${telLimpo})`;
    const periodoRemoto = dataHojeIso;

    if (!forcar) {
      const remotoEnviado = await verificarEnvioRemoto({
        tipo: tipoRemoto,
        destinatario: destRemoto,
        periodo: periodoRemoto,
        fetchFn,
      });

      if (remotoEnviado === true) {
        console.log(`[Aniversários] Parabéns para ${destRemoto} (${periodoRemoto}) já enviado anteriormente (verificado na planilha). Ignorando.`);
        registrarLembreteEnviado(eventoId, "aniversario", pessoa.telefone);
        continue;
      }
    }

    const mensagem = montarMensagemAniversario({ nome: pessoa.nome });
    const jid = formatarJidWhatsApp(pessoa.telefone);

    if (client && typeof client.sendMessage === "function") {
      try {
        await client.sendMessage(jid, mensagem);
        console.log(`[Aniversários] Mensagem de parabéns enviada para ${pessoa.nome} (${pessoa.telefone}).`);
        totalEnviados++;
      } catch (errSend) {
        console.error(`[Aniversários] Falha ao enviar parabéns para ${pessoa.telefone}:`, errSend.message);
      }
    } else {
      console.log(`[Aniversários] [Simulação] Parabéns para ${pessoa.telefone}:\n${mensagem}`);
      totalEnviados++;
    }

    registrarLembreteEnviado(eventoId, "aniversario", pessoa.telefone);

    await registrarEnvioRemoto({
      tipo: tipoRemoto,
      destinatario: destRemoto,
      periodo: periodoRemoto,
      detalhes: {
        nome: pessoa.nome,
        telefone: pessoa.telefone,
        dataNascimento: pessoa.dataNascimento,
      },
      fetchFn,
    });

    // Notifica secretaria sobre o aniversário da pessoa
    if (notificarSecretariaFn && typeof notificarSecretariaFn === "function") {
      const cargoInfo = pessoa.cargos ? ` (${pessoa.cargos})` : (pessoa.departamento ? ` (${pessoa.departamento})` : "");
      const msgSecAniv =
        `🎂 *Aniversariante do Dia!*\n\n` +
        `Hoje é aniversário de *${pessoa.nome}*${cargoInfo}!\n` +
        `A mensagem de felicitações já foi enviada no privado. 🎉`;
      try {
        await notificarSecretariaFn(client, msgSecAniv);
      } catch (errSec) {
        console.error(`[Aniversários] Falha ao notificar secretaria sobre aniversário de ${pessoa.nome}:`, errSec.message);
      }
    }
  }

  return { processados: membros.length, aniversariantes: aniversariantes.length, enviados: totalEnviados };
}

const REGEX_A_DEFINIR = /\b(a\s*definir|em\s*defini[çc][ãa]o|ser[áa]\s*definid[oa]s?|vai\s*definir|ainda\s*n[ãa]o\s*definid[oa]s?|n[ãa]o\s*definid[oa]s?|indefinid[oa]s?|a\s*confirmar|pendente|ainda\s*vamos?\s*definir|a\s*decidir|ainda\s*a\s*decidir|em\s*decis[ãa]o|vai\s*decidir|ainda\s*n[ãa]o\s*decidid[oa]s?|n[ãa]o\s*decidid[oa]s?|indecis[oa]s?|a\s*combinar|ainda\s*a\s*combinar|a\s*ver|ainda\s*a\s*ver|ver|a\s*checar|a\s*verificar)\b/i;

const LABELS_CAMPOS_FORM = {
  nome_evento: "Nome do Evento",
  tema: "Tema",
  versiculo: "Versículo",
  horario_inicio: "Horário de Início",
  horario_termino: "Horário de Término",
  horario_inicio_termino: "Horário",
  horario_total: "Horário de Preparação / Limpeza",
  local: "Local",
  preletor: "Preletor(a)",
  responsavel_geral: "Responsável Geral",
  convidado: "Convidado Especial",
  louvor: "Equipe de Louvor",
  decoracao: "Decoração",
  alimentacao: "Alimentação",
  equipe: "Equipe",
  materiais: "Materiais Necessários",
  intercessao: "Intercessão",
  copa: "Copa / Recepção",
  estacionamento: "Estacionamento",
  transmissao: "Transmissão",
  midias: "Mídias / Fotos",
  estilo: "Estilo da Arte",
  cores: "Paleta de Cores",
  paleta: "Paleta de Cores",
  divulgacao: "Canais de Divulgação",
  prazo_imagem: "Prazo para Imagem",
  data_maxima_divulgacao: "Data Máxima de Divulgação",
  som: "Sonorização / Multimídia",
  sonorizacao: "Sonorização",
  equipe_apoio: "Equipe de Apoio",
  voluntarios: "Voluntários",
  observacoes: "Observações Gerais",
};

function extrairItensADefinirFormulario(payload) {
  if (!payload) return [];
  let p = payload;
  if (typeof p === "string") {
    try {
      p = JSON.parse(p);
    } catch {
      return [];
    }
  }
  if (!p || typeof p !== "object") return [];

  const itens = [];
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === "string" && REGEX_A_DEFINIR.test(v.trim())) {
      itens.push({
        campo: LABELS_CAMPOS_FORM[k] || k,
        valor: v.trim(),
      });
    }
  }
  return itens;
}


function montarMensagemItensADefinir({ nome = "", evento = "", data = "", itens = [], diasAntecedencia = 7 } = {}) {
  const saudacao = nome ? `Olá, *${nome}*! Tudo bem?` : "Olá! Tudo bem?";
  const dataFormatada = formatarDataBrasil(data);
  const dataStr = dataFormatada ? ` em *${dataFormatada}*` : "";

  let listaItens = "";
  for (const item of itens) {
    listaItens += `• *${item.campo}:* _${item.valor}_\n`;
  }

  return (
    `🔔 *Lembrete de Alinhamento - Faltam ${diasAntecedencia} dias!*\n\n` +
    `${saudacao}\n\n` +
    `Faltam apenas *${diasAntecedencia} dias* para a realização do evento *${evento}*${dataStr}!\n\n` +
    `No formulário de agendamento, os seguintes itens haviam ficado marcados como *a definir*:\n` +
    `${listaItens}\n` +
    `Eles já foram definidos? Você pode atualizar o formulário diretamente no portal (https://comunidadecristacurados.com.br/gestao) ou responder diretamente a esta mensagem com as definições para alinharmos tudo certinho!\n\n` +
    `_Seguimos à disposição e em oração pelo seu evento!_ 🙏✨`
  );
}

/**
 * Faltando 7 dias para o evento, verifica se há respostas "a definir" no formulário
 * e envia uma mensagem ao líder perguntando se já foram definidas.
 */
async function processarLembretesItensADefinir({
  client,
  buscarEventos,
  agendasParaLer = [],
  diasAntecedencia = 7,
  dataBase = new Date(),
  notificarSecretariaFn = notificarSecretaria,
  etapas = null,
  fetchFn = globalThis.fetch,
  forcar = false,
} = {}) {
  if (!buscarEventos || typeof buscarEventos !== "function") {
    return { processados: 0, enviados: 0 };
  }

  const targetDate = new Date(dataBase);
  targetDate.setDate(targetDate.getDate() + diasAntecedencia);

  const ano = targetDate.getFullYear();
  const mes = String(targetDate.getMonth() + 1).padStart(2, "0");
  const dia = String(targetDate.getDate()).padStart(2, "0");
  const dataAlvoStr = `${ano}-${mes}-${dia}`;

  const inicioDia = new Date(ano, targetDate.getMonth(), targetDate.getDate(), 0, 0, 0).toISOString();
  const fimDia = new Date(ano, targetDate.getMonth(), targetDate.getDate(), 23, 59, 59).toISOString();

  console.log(`[Itens a Definir] Verificando eventos de ${dataAlvoStr} (${diasAntecedencia} dias)...`);

  let eventos = [];
  try {
    eventos = await buscarEventos(inicioDia, fimDia);
  } catch (err) {
    console.error("[Itens a Definir] Erro ao buscar eventos:", err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }

  if (!Array.isArray(eventos) || eventos.length === 0) {
    return { processados: 0, enviados: 0 };
  }

  let totalEnviados = 0;
  const tipoLembrete = `${diasAntecedencia}_dias_itens_a_definir`;

  for (const ev of eventos) {
    if (ehEnsaio(ev) || ehReuniao(ev) || ehAtendimentoPastoral(ev) || /treinamento|curso|capacita[çc][ãa]o/i.test(ev.summary || "") || /treinamento|curso/i.test(ev.description || "")) {
      continue;
    }

    const datasInfo = extrairDatasEvento(ev);
    const primeiroDia = datasInfo.primeiroDia;
    const ehMultiplosDias = datasInfo.ehMultiplosDias;

    // Para eventos com mais de 1 dia o dia do lembrete conta como o primeiro e somente esse
    if (ehMultiplosDias && primeiroDia && primeiroDia !== dataAlvoStr) {
      console.log(`[Itens a Definir] Evento com mais de 1 dia "${ev.summary}" ignorado para ${dataAlvoStr} (o lembrete conta apenas pelo 1º dia: ${primeiroDia}).`);
      continue;
    }
    if (primeiroDia && primeiroDia !== dataAlvoStr) {
      continue;
    }

    const titulo = ev.summary || "Evento";
    const tituloBase = titulo.replace(/\s*-\s*Sess[ãa]o\s*\d+/i, "").replace(/\s*\(Sess[ãa]o\s*\d+\)/i, "").trim();
    const eventoId = ev.id || `${tituloBase}_${primeiroDia || dataAlvoStr}`;
    const jaEnviado = buscarLembreteEnviado(eventoId, tipoLembrete);
    if (jaEnviado) {
      continue;
    }

    const form = obterFormularioEvento(titulo);
    if (!form || !form.payload) {
      continue;
    }

    let payload = {};
    if (typeof form.payload === "string") {
      try {
        payload = JSON.parse(form.payload);
      } catch { }
    } else if (typeof form.payload === "object" && form.payload !== null) {
      payload = form.payload;
    }

    const itensADefinir = [];
    for (const [k, v] of Object.entries(payload)) {
      if (typeof v === "string" && REGEX_A_DEFINIR.test(v.trim())) {
        itensADefinir.push({
          campo: LABELS_CAMPOS_FORM[k] || k,
          valor: v.trim(),
        });
      }
    }

    if (itensADefinir.length === 0) {
      continue;
    }

    let telDest = payload.responsavel_telefone || payload.telefone_lider || form.solicitanteId;
    let nomeDest = payload.responsavel_nome || payload.nome_lider || payload.nomeSolicitante || "";

    if (!telDest && ev.description) {
      const matchTel = ev.description.match(/(?:Telefone\s*(?:Respons[áa]vel|Solicitante)?|Tel(?:efone)?)\s*:\s*([^\n\r]+)/i);
      if (matchTel) telDest = matchTel[1].trim().replace(/\D/g, "");
      const matchSol = ev.description.match(/(?:Respons[áa]vel|Solicitante)\s*:\s*([^\n\r]+)/i);
      if (matchSol) nomeDest = matchSol[1].trim();
    }

    if (!telDest) {
      continue;
    }

    const user = obterUsuarioPorTelefone(telDest);
    if (user && user.nome) nomeDest = user.nome;

    const dataEv = datasInfo.dataExibicao || (ev.start?.dateTime ? ev.start.dateTime.split("T")[0] : (ev.start?.date || dataAlvoStr));
    const tipoRemoto = "lembrete_itens_a_definir";
    const telLimpo = String(telDest || "").replace(/\D/g, "");
    const destRemoto = `${nomeDest || "Líder"} (${telLimpo || telDest}) - ${eventoId}`;
    const periodoRemoto = `alinhamento_${eventoId}_${dataAlvoStr}`;

    if (!forcar) {
      let remotoEnviado = await verificarEnvioRemoto({
        tipo: tipoRemoto,
        destinatario: destRemoto,
        periodo: periodoRemoto,
        fetchFn,
      });
      if (!remotoEnviado) {
        remotoEnviado = await verificarEnvioRemoto({
          tipo: tipoRemoto,
          destinatario: destRemoto,
          periodo: dataAlvoStr,
          fetchFn,
        });
      }

      if (remotoEnviado === true) {
        console.log(`[Itens a Definir] ${tipoRemoto} para ${destRemoto} (${periodoRemoto}) já enviado anteriormente (planilha de logs). Ignorando.`);
        registrarLembreteEnviado(eventoId, tipoLembrete, telDest);
        continue;
      }
    }

    const mensagem = montarMensagemItensADefinir({
      nome: nomeDest,
      evento: titulo,
      data: dataEv,
      itens: itensADefinir,
      diasAntecedencia,
    });

    const jid = formatarJidWhatsApp(telDest);
    if (client && typeof client.sendMessage === "function") {
      try {
        await client.sendMessage(jid, mensagem);
        console.log(`[Itens a Definir] Lembrete de 7 dias enviado para ${nomeDest} (${telDest}) sobre "${titulo}".`);
        totalEnviados++;
      } catch (errSend) {
        console.error(`[Itens a Definir] Falha ao enviar lembrete para ${telDest}:`, errSend.message);
      }
    } else {
      console.log(`[Itens a Definir] [Simulação] Envio para ${telDest} sobre "${titulo}":\n${mensagem}`);
      totalEnviados++;
    }

    registrarLembreteEnviado(eventoId, tipoLembrete, telDest);

    await registrarEnvioRemoto({
      tipo: tipoRemoto,
      destinatario: destRemoto,
      periodo: periodoRemoto,
      detalhes: {
        evento: titulo,
        itens: itensADefinir.map((i) => i.campo).join(", "),
      },
      fetchFn,
    });

    // Deixa o bot aberto para resposta do líder sobre os itens a definir
    const destJid = formatarJidWhatsApp(telDest);
    const dadosEspera = {
      telefone: telLimpo,
      eventoId,
      eventoNome: titulo,
      tipoLembrete: "itens_a_definir",
      dataEvento: dataEv,
      destinatarioNome: nomeDest || "",
    };
    registrarLembreteAguardandoResposta(dadosEspera);

    if (etapas && typeof etapas === "object") {
      const infoEtapa = {
        fluxo: "resposta_lembrete",
        etapa: "aguardando_resposta",
        ...dadosEspera,
      };
      etapas[destJid] = infoEtapa;
      etapas[telLimpo] = infoEtapa;
    }

    // Notifica secretaria sobre envio do lembrete de itens a definir
    if (notificarSecretariaFn && typeof notificarSecretariaFn === "function") {
      const msgSec =
        `📋 *Aviso à Secretaria - Itens a Definir*\n\n` +
        `Lembrete de *7 dias* enviado ao líder *${nomeDest || "Líder"}* (${telDest}) solicitando definições pendentes do evento *${titulo}* (${dataEv}).\n` +
        `Aguardando retorno do líder.`;
      try {
        await notificarSecretariaFn(client, msgSec);
      } catch (errSec) {
        console.error(`[Itens a Definir] Falha ao notificar secretaria:`, errSec.message);
      }
    }
  }

  return { processados: eventos.length, enviados: totalEnviados };
}

/**
 * Cobrança de preenchimento obrigatório de formulário de evento:
 * Se após 1 dia (24h) da aprovação da Secretaria o líder não tiver preenchido,
 * o bot envia uma mensagem de cobrança pelo WhatsApp.
 */
async function processarCobrancasFormularioPendente({ client, forcar = false } = {}) {
  try {
    if (!db || typeof db.buscarPendenciasFormularioNaoPreenchidas !== 'function') {
      return { processados: 0, enviados: 0 };
    }

    const pendentes = db.buscarPendenciasFormularioNaoPreenchidas(24);
    if (!Array.isArray(pendentes) || pendentes.length === 0) {
      return { processados: 0, enviados: 0 };
    }

    let enviados = 0;
    for (const item of pendentes) {
      // 1. Verifica se no meio tempo o formulário já foi preenchido
      const form = obterFormularioEvento(item.evento);
      if (form && form.payload) {
        let p = typeof form.payload === 'string' ? JSON.parse(form.payload) : form.payload;
        const tema = (p.tema || '').trim();
        if (tema && !REGEX_A_DEFINIR.test(tema) && tema.toLowerCase() !== 'a definir') {
          if (typeof db.marcarFormularioComoPreenchido === 'function') {
            db.marcarFormularioComoPreenchido(item.evento);
          }
          continue;
        }
      }

      let jid = item.solicitanteId;
      if (!jid) continue;
      jid = jid.includes('@') ? jid : `${jid.replace(/\D/g, '')}@c.us`;

      const nomeDest = item.solicitanteNome || 'Líder';
      const msgCobranca =
        `⚠️ *Lembrete: Preenchimento Obrigatório de Formulário de Evento*\n\n` +
        `Olá, *${nomeDest}*!\n\n` +
        `Já se passaram 24 horas desde que o seu evento *"${item.evento}"* (${item.dataEvento}) foi aprovado pela Secretaria, mas ainda identificamos que o formulário com os detalhes do evento não foi preenchido.\n\n` +
        `📋 O preenchimento deste formulário é *obrigatório* para a organização da igreja e divulgação da mídia.\n\n` +
        `👉 *Acesse agora para preencher:*\n` +
        `🔗 https://comunidadecristacurados.com.br/gestao\n\n` +
        `_(Acesse o portal com seu login, localize o evento no calendário ou na aba "Fichas de Eventos" e clique em "Terminar de Responder / Ver Formulário")_\n\n` +
        `Contamos com a sua colaboração! 🙏✨`;

      if (client && typeof client.sendMessage === 'function') {
        try {
          await client.sendMessage(jid, msgCobranca);
          console.log(`[Formulário 24h] Cobrança de formulário enviada para ${jid} (${item.evento})`);
          enviados++;
        } catch (errSend) {
          console.error(`[Formulário 24h] Erro ao enviar cobrança para ${jid}:`, errSend.message);
        }
      }

      if (typeof db.marcarLembrete24hEnviado === 'function') {
        db.marcarLembrete24hEnviado(item.id);
      }
    }

    return { processados: pendentes.length, enviados };
  } catch (err) {
    console.error('[Formulário 24h] Erro ao processar cobranças:', err.message);
    return { processados: 0, enviados: 0, erro: err.message };
  }
}

function iniciarAgendadorLembretes({
  client,
  buscarEventos,
  agendasParaLer = [],
  horaExecucao = 8,
  etapas = null,
} = {}) {
  // Singleton: se o WhatsApp reconectar e chamar iniciarAgendadorLembretes novamente,
  // cancela os timers antigos para impedir agendadores duplicados em paralelo!
  if (agendadorAtivo) {
    try {
      clearTimeout(agendadorAtivo.timeoutInicial);
      clearInterval(agendadorAtivo.timer);
      console.log("[Agendador Lembretes] Instância anterior do agendador encerrada antes de iniciar nova (proteção contra duplicidade).");
    } catch (_) { }
    agendadorAtivo = null;
  }

  let ultimoDiaExecutado = obterUltimaExecucaoRotina("rotina_diaria_lembretes");

  async function checarExecutar(forcar = false) {
    if (executandoAgendadorGlobal) {
      console.log("[Agendador Lembretes] Execução já em andamento globalmente. Ignorando chamada concorrente.");
      return;
    }
    const agora = moment.tz("America/Sao_Paulo");
    const diaHoje = agora.format("YYYY-MM-DD");
    const horaSp = agora.hour();

    if (!forcar) {
      if (!ehHorarioComercialEnvio(agora.toDate()) || horaSp < horaExecucao) {
        console.log(`[Agendador Lembretes] Bloqueio: fora do horário comercial de envio (08:00 às 18:00). Hora atual: ${horaSp}h.`);
        return;
      }
      const ultimaData = obterUltimaExecucaoRotina("rotina_diaria_lembretes");
      if (ultimaData === diaHoje) {
        console.log(`[Agendador Lembretes] Rotina diária de lembretes já executada hoje (${diaHoje}). Pulando execução.`);
        return;
      }
    }

    executandoAgendadorGlobal = true;
    if (!forcar) {
      registrarExecucaoRotina("rotina_diaria_lembretes", diaHoje);
      ultimoDiaExecutado = diaHoje;
    }
    try {
      // 0. Parabéns aos aniversariantes do dia (diariamente às 08:00)
      try {
        await processarAniversariantesDoDia({ client });
      } catch (e0) {
        console.error("[Agendador Lembretes] Erro em aniversariantes:", e0.message);
      }

      // 1. Lembretes de itens a definir no formulário (7 dias antes)
      try {
        await processarLembretesItensADefinir({
          client,
          buscarEventos,
          agendasParaLer,
          diasAntecedencia: 7,
          etapas,
        });
      } catch (e1) {
        console.error("[Agendador Lembretes] Erro em itens a definir:", e1.message);
      }

      // 2. Lembretes de eventos gerais para os líderes (5 dias de antecedência)
      try {
        await processarLembretesEventos({
          client,
          buscarEventos,
          agendasParaLer,
          diasAntecedencia: 5,
          etapas,
        });
      } catch (e2) {
        console.error("[Agendador Lembretes] Erro em lembretes 5 dias:", e2.message);
      }

      // 3. Lembretes de eventos gerais para os líderes (3 dias de antecedência)
      try {
        await processarLembretesEventos({
          client,
          buscarEventos,
          agendasParaLer,
          diasAntecedencia: 3,
          etapas,
        });
      } catch (e3) {
        console.error("[Agendador Lembretes] Erro em lembretes 3 dias:", e3.message);
      }

      // 4. Lembretes de reuniões e atendimentos pastorais (1 dia antes)
      try {
        await processarLembretesEventos({
          client,
          buscarEventos,
          agendasParaLer,
          diasAntecedencia: 1,
          etapas,
        });
      } catch (e4) {
        console.error("[Agendador Lembretes] Erro em reuniões/atendimentos 1 dia:", e4.message);
      }

      // 5. Lembretes de divulgação no grupo MULTIMÍDIAS (5 dias antes)
      try {
        await processarLembretesDivulgacaoMultimidia({
          client,
          diasAntecedencia: 5,
        });
      } catch (e5) {
        console.error("[Agendador Lembretes] Erro em multimídias 5 dias:", e5.message);
      }

      // 6. Lembretes de divulgação no grupo MULTIMÍDIAS (3 dias antes)
      try {
        await processarLembretesDivulgacaoMultimidia({
          client,
          diasAntecedencia: 3,
        });
      } catch (e6) {
        console.error("[Agendador Lembretes] Erro em multimídias 3 dias:", e6.message);
      }

      // 7. Agenda quinzenal para secretárias (toda segunda-feira)
      try {
        await processarEnvioAgendaSecretarias({
          client,
          buscarEventos,
          agendasParaLer,
        });
      } catch (e7) {
        console.error("[Agendador Lembretes] Erro em agenda secretárias:", e7.message);
      }

      // 8. Atualizações de inscritas para líderes da Rede de Mulheres (faltando 10, 5 e 3 dias)
      try {
        const { processarNotificacoesRedeMulheres } = require("../web/culto_mulheres_notificacoes");
        await processarNotificacoesRedeMulheres({ client });
      } catch (errMulheres) {
        console.error("[Agendador Lembretes] Erro na rotina Rede de Mulheres:", errMulheres.message);
      }

      // 9. Limpeza automática: todo dia seguinte a um evento, apaga pendências do evento encerrado
      limparLembretesEventosPassados();

      registrarExecucaoRotina("rotina_diaria_lembretes", diaHoje);
      ultimoDiaExecutado = diaHoje;
    } catch (err) {
      console.error("[Agendador Lembretes] Erro no processamento:", err);
    } finally {
      executandoAgendadorGlobal = false;
    }
  }

  // Executa uma vez após 1 minuto da inicialização SE estiver no horário comercial e ainda não executou hoje
  const timeoutInicial = setTimeout(() => {
    limparLembretesEventosPassados();
    const agora = moment.tz("America/Sao_Paulo");
    const diaHoje = agora.format("YYYY-MM-DD");
    const horaSp = agora.hour();
    const ultimaData = obterUltimaExecucaoRotina("rotina_diaria_lembretes");
    if (horaSp >= horaExecucao && horaSp < 18 && ultimaData !== diaHoje) {
      checarExecutar();
    } else {
      console.log(`[Agendador Lembretes] Inicialização: fora do horário comercial (08:00 às 18:00) ou rotina já executada hoje (${ultimaData}). Hora atual: ${horaSp}h.`);
    }
  }, 60 * 1000);

  // Executa periodicamente (a cada 15 min) checando rotina diária e horários específicos
  const timer = setInterval(() => {
    const agora = moment.tz("America/Sao_Paulo");
    const diaHoje = agora.format("YYYY-MM-DD");
    const horaSp = agora.hour();
    const ultimaData = obterUltimaExecucaoRotina("rotina_diaria_lembretes");
    if (horaSp >= horaExecucao && horaSp < 18 && ultimoDiaExecutado !== diaHoje && ultimaData !== diaHoje) {
      checarExecutar();
    }
  }, 15 * 60 * 1000);

  agendadorAtivo = { timer, timeoutInicial, checarExecutar };
  return agendadorAtivo;
}

module.exports = {
  formatarDataBrasil,
  formatarHoraBrasil,
  formatarJidWhatsApp,
  montarMensagemLembrete,
  montarMensagemLembreteMultimidia,
  montarMensagemConfirmacaoAtendimento,
  montarMensagemConfirmacaoReuniao,
  montarMensagemAgendaQuinzenalSecretarias,
  montarMensagemAniversario,
  montarMensagemItensADefinir,
  ehEnsaio,
  ehEnsaioEpifania,
  ehReuniao,
  ehAtendimentoPastoral,
  buscarLembreteEnviado,
  registrarLembreteEnviado,
  registrarLembreteAguardandoResposta,
  buscarLembreteAguardandoResposta,
  removerLembreteAguardandoResposta,
  limparLembretesEventosPassados,
  isDataEventoPassada,
  verificarEnvioRemoto,
  registrarEnvioRemoto,
  obterPeriodoSemana,
  URL_PLANILHA_LOGS_PADRAO,
  obterUltimaExecucaoRotina,
  registrarExecucaoRotina,
  registrarAgendamentoPastoral,
  buscarPastorAgendamento,
  processarLembretesEventos,
  processarLembretesDivulgacaoMultimidia,
  processarEnvioAgendaSecretarias,
  processarAniversariantesDoDia,
  processarLembretesItensADefinir,
  processarCobrancasFormularioPendente,
  iniciarAgendadorLembretes,
  extrairDatasEvento,
  normalizarDataParaIso,
  unificarEventosPreparacaoLimpeza,
  identificarInfoPreparacaoLimpeza,
  montarMensagemPreparacaoLimpeza,
  extrairItensADefinirFormulario,
  REGEX_A_DEFINIR,
  LABELS_CAMPOS_FORM,
  ehHorarioComercialEnvio,
};
