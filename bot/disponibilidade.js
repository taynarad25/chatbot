const moment = require("moment-timezone");
const { AGENDAS_INTERNAS } = require("./agendasInternas");

const DIAS_SEMANA_ABREV = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const MESES_NOMES_DISP = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

/**
 * Identifica se um evento ou tipo corresponde a "Uso do Salão" (eventos particulares de membros).
 * Uso do Salão NÃO conta como evento da igreja para a Regra do Sábado Livre
 * e também NÃO é bloqueado no último sábado livre do mês.
 */
function isEventoUsoSalao(ev) {
  if (!ev) return false;
  if (typeof ev === "string") {
    const s = ev.toLowerCase().trim();
    return s === "uso_salao" || s === "uso do salão" || s === "uso do salao";
  }
  if (AGENDAS_INTERNAS && AGENDAS_INTERNAS.USO_SALAO && ev.calendarId === AGENDAS_INTERNAS.USO_SALAO) {
    return true;
  }
  const tipo = String(ev.tipo || "").toLowerCase().trim();
  if (tipo === "uso_salao" || tipo === "uso do salão" || tipo === "uso do salao") {
    return true;
  }
  const titulo = String(ev.summary || ev.titulo || ev.evento || ev.nomeEvento || "").toLowerCase();
  if (/uso\s+do\s+sal[aã]o/i.test(titulo)) {
    return true;
  }
  return false;
}

function isEventoIgnoradoParaRegraSabadoLivre(ev) {
  if (!ev) return true;
  const status = String(ev.status || "").toLowerCase().trim();
  if (status === "cancelled" || status === "recusado" || status === "cancelado") return true;
  const tipo = String(ev.tipo || "").toLowerCase().trim();
  if (tipo === "cancelar" || tipo === "alterar" || tipo === "cancelamento") return true;
  if (isEventoUsoSalao(ev)) return true;
  const titulo = String(ev.summary || ev.titulo || ev.evento || ev.nomeEvento || "").toLowerCase();
  if (titulo.includes("sábado livre") || titulo.includes("sabado livre")) return true;
  return false;
}

function extrairDatasCobertasEvento(ev, anoFallback) {
  const datas = [];
  if (!ev) return datas;

  if (ev.start && (ev.start.dateTime || ev.start.date)) {
    const evStart = moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day");
    if (!evStart.isValid()) return datas;
    let evEnd = evStart.clone();
    if (ev.start.date && !ev.start.dateTime) {
      if (ev.end?.date) {
        const endMom = moment.tz(ev.end.date, "America/Sao_Paulo").startOf("day");
        if (endMom.isAfter(evStart, "day")) {
          evEnd = endMom.subtract(1, "day");
        }
      }
    } else if (ev.end?.dateTime) {
      const mEnd = moment.tz(ev.end.dateTime, "America/Sao_Paulo");
      if (mEnd.isValid()) {
        // Evento noturno que termina na madrugada seguinte (antes das 06h) conta apenas no dia de início
        if (mEnd.isAfter(evStart, "day") && mEnd.hour() < 6) {
          evEnd = evStart.clone();
        } else {
          evEnd = mEnd.clone().startOf("day");
        }
      }
    }
    const cursor = evStart.clone();
    while (cursor.isSameOrBefore(evEnd, "day")) {
      datas.push(cursor.format("YYYY-MM-DD"));
      cursor.add(1, "day");
    }
    return datas;
  }

  if (ev.data) {
    const raw = String(ev.data).trim();
    const anoRef = anoFallback || moment.tz("America/Sao_Paulo").year();
    let mIni = null;
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      mIni = moment.tz(raw.slice(0, 10), "YYYY-MM-DD", "America/Sao_Paulo").startOf("day");
    } else {
      const partes = raw.split("/");
      if (partes.length === 2) {
        mIni = moment.tz(`${partes[0]}/${partes[1]}/${anoRef}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
      } else if (partes.length >= 3) {
        mIni = moment.tz(`${partes[0]}/${partes[1]}/${partes[2].slice(0, 4)}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
      }
    }
    if (mIni && mIni.isValid()) {
      datas.push(mIni.format("YYYY-MM-DD"));
    }
  }

  return datas;
}

/**
 * Calcula quantos sábados existem no mês (ano, mes), quais já têm programação da igreja
 * (ignorando Uso do Salão) e quais ainda estão livres.
 */
function obterStatusSabadosDoMes({ eventos = [], ano, mes }) {
  const todosSabados = [];
  const cur = moment.tz([ano, mes - 1, 1], "America/Sao_Paulo").startOf("day");
  const fimMes = cur.clone().endOf("month");

  while (cur.isSameOrBefore(fimMes, "day")) {
    if (cur.day() === 6) {
      todosSabados.push(cur.format("YYYY-MM-DD"));
    }
    cur.add(1, "day");
  }

  const todosSet = new Set(todosSabados);
  const sabadosOcupados = new Set();

  for (const ev of (eventos || [])) {
    if (isEventoIgnoradoParaRegraSabadoLivre(ev)) continue;
    const datasEv = extrairDatasCobertasEvento(ev, ano);
    for (const dIso of datasEv) {
      if (todosSet.has(dIso)) {
        sabadosOcupados.add(dIso);
      }
    }
  }

  const sabadosLivres = todosSabados.filter((s) => !sabadosOcupados.has(s));

  return {
    todosSabados,
    sabadosOcupados,
    sabadosLivres,
    totalSabados: todosSabados.length,
    totalOcupados: sabadosOcupados.size,
    totalLivres: sabadosLivres.length,
    ultimoSabadoLivre: sabadosLivres.length === 1 ? sabadosLivres[0] : null,
  };
}

/**
 * Regra dinâmica do Sábado Livre:
 * - Todo mês precisa manter pelo menos 1 sábado livre de eventos da igreja.
 * - Não é fixo (pode ser qualquer sábado que restar livre).
 * - Só bloqueia quando restar apenas 1 sábado livre no mês (ex: 3 de 4 sábados já ocupados).
 * - NÃO se aplica a "uso_salao" (Uso do Salão não conta como evento e pode ser marcado no último sábado livre).
 * - Aplica-se a qualquer outro agendamento da igreja (evento, culto temático, ação, treinamento, reunião, ensaio, etc.).
 */
function verificarRegraSabadoLivreDoMes({ eventos = [], ano, mes, dia, dateObj, tipo = "evento" }) {
  if (isEventoUsoSalao(tipo)) {
    return { bloqueado: false, motivo: null };
  }

  let m;
  if (dateObj) {
    m = moment.tz(dateObj, "America/Sao_Paulo").startOf("day");
  } else if (dia && mes && ano) {
    m = moment.tz(`${dia}/${mes}/${ano}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
  } else {
    return { bloqueado: false, motivo: null };
  }

  if (!m.isValid() || m.day() !== 6) {
    return { bloqueado: false, motivo: null };
  }

  const anoAlvo = m.year();
  const mesAlvo = m.month() + 1;
  const targetIso = m.format("YYYY-MM-DD");
  const dataFormatada = m.format("DD/MM");

  const status = obterStatusSabadosDoMes({ eventos, ano: anoAlvo, mes: mesAlvo });

  // Se esse sábado já está ocupado por algum evento da igreja, agendar em outro horário nele
  // não reduz a quantidade de sábados livres restantes (a checagem de conflito de horário trata sobreposição)
  if (status.sabadosOcupados.has(targetIso)) {
    return { bloqueado: false, motivo: null, status };
  }

  // Se restar apenas 1 sábado livre (este próprio sábado) ou nenhum, bloqueia pela Regra do Sábado Livre
  if (status.totalLivres <= 1) {
    const mesNome = MESES_NOMES_DISP[m.month()] || `${mesAlvo}`;
    return {
      bloqueado: true,
      motivo: "regra_sabado_livre",
      date: targetIso,
      dataFormatada,
      totalSabados: status.totalSabados,
      totalOcupados: status.totalOcupados,
      status,
      mensagem: `❌ O sábado ${dataFormatada} está bloqueado automaticamente pela *Regra do Sábado Livre*: todo mês precisa manter pelo menos 1 sábado livre de eventos da igreja (os outros ${status.totalOcupados} sábados de ${mesNome} já possuem programação). Por favor, escolha outro dia ou outro mês.`,
    };
  }

  return { bloqueado: false, motivo: null, status };
}

/**
 * Verifica se um agendamento colide com os cultos programados aos domingos:
 * - 1º Domingo do Mês: Santa Ceia (08h30) -> bloqueia das 00:00 às 13:00 (livre após 13h)
 * - Demais Domingos: Culto de Celebração (18h00) -> bloqueia das 16:00 às 23:59 (livre até as 16h)
 * - Eventos de DIA TODO são bloqueados em qualquer domingo.
 */
function verificarConflitoCultoDomingo({ ano, mes, dia, dateObj, isDiaInteiro, horarioInicio, horarioFim }) {
  let m;
  if (dateObj) {
    m = moment.tz(dateObj, "America/Sao_Paulo").startOf("day");
  } else if (dia && mes && ano) {
    m = moment.tz(`${dia}/${mes}/${ano}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
  } else {
    return { conflito: false };
  }

  if (m.day() !== 0) {
    return { conflito: false };
  }

  const ehPrimeiroDomingo = m.date() <= 7;
  const dataFormatada = m.format("DD/MM");

  if (isDiaInteiro) {
    if (ehPrimeiroDomingo) {
      return {
        conflito: true,
        subtipo: "ceia",
        dataFormatada,
        mensagem: `❌ Não é possível agendar eventos de *DIA TODO* no domingo (${dataFormatada}). No 1º domingo do mês celebramos a *Santa Ceia* às 08h30 e o templo fica reservado até as 13h. Por favor, escolha outro dia ou agende com horário a partir das 13h.`,
      };
    } else {
      return {
        conflito: true,
        subtipo: "culto_domingo",
        dataFormatada,
        mensagem: `❌ Não é possível agendar eventos de *DIA TODO* no domingo (${dataFormatada}). Aos domingos realizamos o *Culto de Celebração* às 18h e o espaço da igreja fica reservado a partir das 16h. Por favor, escolha outro dia ou agende com horário até as 16h.`,
      };
    }
  }

  if (horarioInicio) {
    const [hIni, mIni = 0] = horarioInicio.split(":").map(Number);
    const [hFim, mFim = 0] = horarioFim ? horarioFim.split(":").map(Number) : [hIni + 1, mIni];
    const minInicio = hIni * 60 + mIni;
    const minFim = hFim * 60 + mFim;

    if (ehPrimeiroDomingo) {
      // Bloqueio das 00:00 às 13:00 (0 a 780 minutos)
      if (minInicio < 780 && minFim > 0) {
        return {
          conflito: true,
          subtipo: "ceia",
          dataFormatada,
          mensagem: `❌ No dia ${dataFormatada} (1º domingo do mês) celebramos a *Santa Ceia* às 08h30. O espaço da igreja fica reservado até as *13h*. Por favor, escolha outro horário a partir das 13h ou outra data.`,
        };
      }
    } else {
      // Bloqueio das 16:00 às 23:59 (960 a 1440 minutos)
      if (minFim > 960 && minInicio < 1440) {
        return {
          conflito: true,
          subtipo: "culto_domingo",
          dataFormatada,
          mensagem: `❌ Aos domingos realizamos o *Culto de Celebração* às 18h e o espaço da igreja fica reservado a partir das *16h*. Por favor, escolha um horário que termine até as 16h ou agende para outro dia.`,
        };
      }
    }
  }

  return { conflito: false, ehDomingo: true, ehPrimeiroDomingo, dataFormatada };
}

/**
 * Calcula as datas disponíveis num mês para um novo evento de agendamento.
 * Não faz nenhuma chamada de rede — `eventos` já deve vir buscado via buscarEventos().
 *
 * Regras aplicadas, nesta ordem:
 * 1. Um dia marcado como "Sábado LIVRE" na agenda do Evangelismo bloqueia esse dia
 *    para qualquer outro agendamento.
 * 2. Se o novo evento é de dia inteiro, qualquer evento existente no dia o bloqueia.
 * 3. Se o novo evento tem horário, verifica sobreposição com buffer de 1h antes/depois
 *    de cada evento existente no dia; um evento existente de dia inteiro sempre bloqueia.
 *
 * @param {moment.Moment} [deps.agora] - momento de referência para "hoje" (dias antes disso
 *   nunca ficam disponíveis); parametrizável só para permitir testes determinísticos.
 * @returns {{ disponiveis: Date[], conflito: object|null }} conflito guarda apenas o
 *   primeiro conflito encontrado (na ordem cronológica), para a mensagem de erro.
 */
function calcularDisponibilidade({
  eventos,
  evangelismoCalendarId,
  ano,
  mes, // 1-12
  diaSemanaFiltro, // 0-6 ou "TODOS"
  isDiaInteiro,
  horarioInicio, // "HH:MM", ignorado se isDiaInteiro
  horarioFim, // "HH:MM", ignorado se isDiaInteiro
  rede,
  tipo = "evento",
  agora = moment.tz("America/Sao_Paulo"),
}) {
  let firstConflictDetails = null;

  const isSabadoLivreEvangelismo = (ev) =>
    ev.calendarId === evangelismoCalendarId && ev.summary && ev.summary.toLowerCase().includes("sábado livre");

  const sabadosLivresEvangelismo = eventos
    .filter(isSabadoLivreEvangelismo)
    .map((ev) => moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day").format("YYYY-MM-DD"));

  const hojeSP = agora.clone().startOf("day");

  let diasPossiveis = [];
  let dataCursor = new Date(ano, mes - 1, 1);
  while (dataCursor.getMonth() === mes - 1) {
    const diaCorreto = diaSemanaFiltro === "TODOS" || dataCursor.getDay() === diaSemanaFiltro;
    const naoPassado = moment(dataCursor).tz("America/Sao_Paulo").startOf("day").isSameOrAfter(hojeSP);
    if (diaCorreto && naoPassado) {
      diasPossiveis.push(new Date(dataCursor));
    }
    dataCursor.setDate(dataCursor.getDate() + 1);
  }

  let disponiveis = diasPossiveis.filter((dataMsg) => {
    const dTarget = moment(dataMsg).tz("America/Sao_Paulo").startOf("day");
    const dTargetFormatted = dTarget.format("YYYY-MM-DD");

    if (sabadosLivresEvangelismo.includes(dTargetFormatted)) {
      if (!firstConflictDetails) {
        firstConflictDetails = { type: "sabado_livre", date: dTargetFormatted };
      }
      return false;
    }

    const conflitoSabadoLivre = verificarRegraSabadoLivreDoMes({
      eventos,
      dateObj: dataMsg,
      tipo,
    });
    if (conflitoSabadoLivre.bloqueado) {
      if (!firstConflictDetails) {
        firstConflictDetails = {
          type: "regra_sabado_livre",
          date: dTargetFormatted,
          mensagem: conflitoSabadoLivre.mensagem,
        };
      }
      return false;
    }

    const conflitoDomingo = verificarConflitoCultoDomingo({
      dateObj: dataMsg,
      isDiaInteiro,
      horarioInicio,
      horarioFim,
    });
    if (conflitoDomingo.conflito) {
      if (!firstConflictDetails) {
        firstConflictDetails = {
          type: "culto_domingo",
          subtipo: conflitoDomingo.subtipo,
          date: dTargetFormatted,
          mensagem: conflitoDomingo.mensagem,
        };
      }
      return false;
    }

    const eventosNoDia = eventos.filter((ev) => {
      if (isSabadoLivreEvangelismo(ev)) return false;

      const evStart = moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day");
      let evEnd = moment.tz(ev.end.dateTime || ev.end.date, "America/Sao_Paulo");

      if (ev.start.date && !ev.start.dateTime) {
        // Evento de dia inteiro: o Google define o fim como o dia seguinte, exclusivo
        evEnd = moment.tz(ev.end.date, "America/Sao_Paulo").subtract(1, "day").endOf("day");
      } else {
        evEnd.endOf("day");
      }

      return dTarget.isBetween(evStart, evEnd, "day", "[]");
    });

    if (isDiaInteiro) {
      if (eventosNoDia.length > 0 && !firstConflictDetails) {
        const conflictingEv = eventosNoDia[0];
        firstConflictDetails = {
          type: "day_long_conflict",
          date: dTargetFormatted,
          summary: conflictingEv.summary || "Evento sem título",
          start: conflictingEv.start.dateTime || conflictingEv.start.date,
          end: conflictingEv.end.dateTime || conflictingEv.end.date,
        };
      }
      return eventosNoDia.length === 0;
    }

    const [hInicioNovo, mInicioNovo] = horarioInicio.split(":").map(Number);
    const [hFimNovo, mFimNovo] = horarioFim.split(":").map(Number);

    const newEventStartMoment = moment(dataMsg).set({ hour: hInicioNovo, minute: mInicioNovo, second: 0, millisecond: 0 });
    const newEventEndMoment = moment(dataMsg).set({ hour: hFimNovo, minute: mFimNovo, second: 0, millisecond: 0 });

    const bufferDuration = moment.duration(60, "minutes");

    for (const ev of eventosNoDia) {
      if (ev.start.date && !ev.start.dateTime) {
        // Evento existente de dia inteiro conflita com qualquer novo evento com horário
        return false;
      }

      const existingEventStart = moment.tz(ev.start.dateTime, "America/Sao_Paulo");
      const existingEventEnd = moment.tz(ev.end.dateTime, "America/Sao_Paulo");

      const bufferedExistingEventStart = existingEventStart.clone().subtract(bufferDuration);
      const bufferedExistingEventEnd = existingEventEnd.clone().add(bufferDuration);

      if (newEventStartMoment.isBefore(bufferedExistingEventEnd) && newEventEndMoment.isAfter(bufferedExistingEventStart)) {
        if (!firstConflictDetails) {
          firstConflictDetails = {
            type: "time_conflict",
            date: dTargetFormatted,
            summary: ev.summary || "Evento sem título",
            start: ev.start.dateTime,
            end: ev.end.dateTime,
          };
        }
        return false;
      }
    }
    return true;
  });

  return { disponiveis, conflito: firstConflictDetails };
}

function montarMensagemConflito(conflito) {
  if (!conflito) {
    return "❌ Não há datas disponíveis para essas condições neste mês.";
  }
  if (conflito.type === "culto_domingo") {
    return conflito.mensagem;
  }
  if (conflito.type === "regra_sabado_livre") {
    return conflito.mensagem || `❌ O sábado ${moment(conflito.date).format("DD/MM")} está bloqueado pela *Regra do Sábado Livre*: todo mês precisa manter pelo menos 1 sábado livre de eventos da igreja. Por favor, escolha outra data ou mês.`;
  }
  if (conflito.type === "sabado_livre") {
    return `❌ Não há datas disponíveis para agendamento no dia ${moment(conflito.date).format("DD/MM")}. Este sábado está reservado como "Sábado LIVRE" do Evangelismo. Por favor, escolha outra data ou mês.`;
  }
  if (conflito.type === "day_long_conflict") {
    return `❌ Não há datas disponíveis para o seu evento de *DIA TODO* no dia ${moment(conflito.date).format("DD/MM")}. Já existe o evento "*${conflito.summary}*" agendado para este dia. Por favor, escolha outra data ou mês.`;
  }
  if (conflito.type === "time_conflict") {
    const conflictingEventStart = moment.tz(conflito.start, "America/Sao_Paulo").format("HH:mm");
    const conflictingEventEnd = moment.tz(conflito.end, "America/Sao_Paulo").format("HH:mm");
    return `❌ Não há datas disponíveis para o seu evento com o horário solicitado no dia ${moment(conflito.date).format("DD/MM")}.
Encontramos um conflito com o evento "*${conflito.summary}*" que ocorre das *${conflictingEventStart}* às *${conflictingEventEnd}*.
Por favor, tente agendar seu evento em outro horário ou data.`;
  }
  return "❌ Não há datas disponíveis para essas condições neste mês.";
}

function montarMensagemDatasDisponiveis(disponiveis, mes) {
  const mesFmt = String(mes).padStart(2, "0");
  let lista = "📅 *Datas Disponíveis:*\n\n";
  disponiveis.forEach((d, i) => {
    const diaFmt = String(d.getDate()).padStart(2, "0");
    lista += `${i + 1} - ${diaFmt}/${mesFmt} (${DIAS_SEMANA_ABREV[d.getDay()]})\n`;
  });
  return lista + "\nDigite o número da opção desejada:";
}

// Verifica se UMA data específica (não o mês inteiro) está disponível, e — se
// isDiaInteiro/horarioInicio/horarioFim não forem informados — só checa se o
// dia como um todo está bloqueado (Sábado LIVRE, evento de dia inteiro já
// existente), retornando os eventos do dia pra quem chamou poder sugerir horários livres.
function verificarDataEspecifica({ eventos, evangelismoCalendarId, ano, mes, dia, rede, tipo = "evento", isDiaInteiro, horarioInicio, horarioFim, agora = moment.tz("America/Sao_Paulo") }) {
  const dTarget = moment.tz(`${dia}/${mes}/${ano}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
  const dTargetFormatted = dTarget.format("YYYY-MM-DD");
  const dataFormatada = dTarget.format("DD/MM");

  if (dTarget.isBefore(agora.clone().startOf("day"))) {
    return { disponivel: false, motivo: "data_passada", dataFormatada };
  }

  const isSabadoLivreEvangelismo = (ev) =>
    ev.calendarId === evangelismoCalendarId && ev.summary && ev.summary.toLowerCase().includes("sábado livre");

  const ehSabadoLivre = eventos.some((ev) =>
    isSabadoLivreEvangelismo(ev) &&
    moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day").format("YYYY-MM-DD") === dTargetFormatted
  );
  if (ehSabadoLivre) {
    return { disponivel: false, motivo: "sabado_livre", dataFormatada };
  }

  const conflitoSabadoLivre = verificarRegraSabadoLivreDoMes({
    eventos,
    ano,
    mes,
    dia,
    tipo,
  });
  if (conflitoSabadoLivre.bloqueado) {
    return {
      disponivel: false,
      motivo: "regra_sabado_livre",
      dataFormatada,
      mensagem: conflitoSabadoLivre.mensagem,
    };
  }

  const conflitoDomingo = verificarConflitoCultoDomingo({
    ano,
    mes,
    dia,
    isDiaInteiro,
    horarioInicio,
    horarioFim,
  });
  if (conflitoDomingo.conflito) {
    return {
      disponivel: false,
      motivo: "culto_domingo",
      subtipo: conflitoDomingo.subtipo,
      dataFormatada,
      mensagem: conflitoDomingo.mensagem,
    };
  }

  const eventosNoDia = eventos.filter((ev) => {
    if (isSabadoLivreEvangelismo(ev)) return false;

    const evStart = moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day");
    let evEnd = moment.tz(ev.end.dateTime || ev.end.date, "America/Sao_Paulo");

    if (ev.start.date && !ev.start.dateTime) {
      evEnd = moment.tz(ev.end.date, "America/Sao_Paulo").subtract(1, "day").endOf("day");
    } else {
      evEnd.endOf("day");
    }

    return dTarget.isBetween(evStart, evEnd, "day", "[]");
  });

  const existeEventoDiaInteiro = eventosNoDia.find((ev) => ev.start.date && !ev.start.dateTime);

  if (isDiaInteiro) {
    if (eventosNoDia.length > 0) {
      return { disponivel: false, motivo: "dia_ocupado", conflito: eventosNoDia[0], dataFormatada };
    }
    return { disponivel: true, dataFormatada };
  }

  if (existeEventoDiaInteiro) {
    return { disponivel: false, motivo: "dia_ocupado", conflito: existeEventoDiaInteiro, dataFormatada };
  }

  if (horarioInicio && horarioFim) {
    const [hInicio, mInicio] = horarioInicio.split(":").map(Number);
    const [hFim, mFim] = horarioFim.split(":").map(Number);
    const novoInicio = dTarget.clone().set({ hour: hInicio, minute: mInicio });
    const novoFim = dTarget.clone().set({ hour: hFim, minute: mFim });
    const buffer = moment.duration(60, "minutes");

    for (const ev of eventosNoDia) {
      const evInicio = moment.tz(ev.start.dateTime, "America/Sao_Paulo").subtract(buffer);
      const evFim = moment.tz(ev.end.dateTime, "America/Sao_Paulo").add(buffer);
      if (novoInicio.isBefore(evFim) && novoFim.isAfter(evInicio)) {
        return { disponivel: false, motivo: "horario_conflito", conflito: ev, dataFormatada };
      }
    }
  }

  return { disponivel: true, dataFormatada, eventosNoDia };
}

// Calcula as janelas de horário livres num dia específico, considerando 1h de
// buffer antes/depois de cada evento já marcado, dentro de uma janela "comercial"
// (7h-22h por padrão) — só pra dar uma sugestão útil, não é uma regra rígida.
function calcularJanelasLivres({ eventosNoDia, ano, mes, dia, inicioDiaHH, fimDiaHH }) {
  const diaBase = moment.tz(`${dia}/${mes}/${ano}`, "D/M/YYYY", "America/Sao_Paulo").startOf("day");
  const ehDomingo = diaBase.day() === 0;
  const ehPrimeiroDomingo = ehDomingo && diaBase.date() <= 7;

  let horaInicioPadrao = inicioDiaHH !== undefined ? inicioDiaHH : 7;
  let horaFimPadrao = fimDiaHH !== undefined ? fimDiaHH : 22;

  if (ehDomingo) {
    if (ehPrimeiroDomingo) {
      // 1º domingo do mês: Santa Ceia bloqueia até 13h
      horaInicioPadrao = Math.max(horaInicioPadrao, 13);
    } else {
      // Demais domingos: Culto de Celebração bloqueia a partir das 16h
      horaFimPadrao = Math.min(horaFimPadrao, 16);
    }
  }

  const limiteInicio = diaBase.clone().set({ hour: horaInicioPadrao, minute: 0 });
  const limiteFim = diaBase.clone().set({ hour: horaFimPadrao, minute: 0 });
  const buffer = moment.duration(60, "minutes");

  const ocupados = (eventosNoDia || [])
    .filter((ev) => ev.start.dateTime)
    .map((ev) => ({
      inicio: moment.tz(ev.start.dateTime, "America/Sao_Paulo").clone().subtract(buffer),
      fim: moment.tz(ev.end.dateTime, "America/Sao_Paulo").clone().add(buffer),
    }))
    .sort((a, b) => a.inicio - b.inicio);

  const mesclados = [];
  for (const bloco of ocupados) {
    const ultimo = mesclados[mesclados.length - 1];
    if (ultimo && bloco.inicio.isSameOrBefore(ultimo.fim)) {
      if (bloco.fim.isAfter(ultimo.fim)) ultimo.fim = bloco.fim;
    } else {
      mesclados.push({ inicio: bloco.inicio, fim: bloco.fim });
    }
  }

  const livres = [];
  let cursor = limiteInicio.clone();
  for (const bloco of mesclados) {
    const inicioBloco = moment.max(bloco.inicio, limiteInicio);
    if (inicioBloco.isAfter(cursor)) {
      livres.push({ inicio: cursor.format("HH:mm"), fim: inicioBloco.format("HH:mm") });
    }
    const fimBloco = moment.min(bloco.fim, limiteFim);
    if (fimBloco.isAfter(cursor)) cursor = fimBloco.clone();
  }
  if (cursor.isBefore(limiteFim)) {
    livres.push({ inicio: cursor.format("HH:mm"), fim: limiteFim.format("HH:mm") });
  }

  return livres.filter((janela) => {
    const [hInicio, mInicio] = janela.inicio.split(":").map(Number);
    const [hFim, mFim] = janela.fim.split(":").map(Number);
    return (hFim * 60 + mFim) - (hInicio * 60 + mInicio) >= 30;
  });
}

function montarMensagemDataEspecificaBloqueada(resultado) {
  const { motivo, conflito, dataFormatada } = resultado;

  if (motivo === "culto_domingo") {
    return resultado.mensagem || `❌ O dia ${dataFormatada} está reservado para culto na igreja. Escolha outro dia ou horário, ou digite *menu* para recomeçar.`;
  }
  if (motivo === "data_passada") {
    return `❌ O dia ${dataFormatada} já passou. Escolha uma data a partir de hoje, ou digite *menu* para recomeçar.`;
  }
  if (motivo === "sabado_livre") {
    return `❌ O dia ${dataFormatada} está reservado como "Sábado LIVRE" do Evangelismo. Escolha outro dia, ou digite *menu* para recomeçar.`;
  }
  if (motivo === "regra_sabado_livre") {
    return resultado.mensagem || `❌ O sábado ${dataFormatada} está bloqueado pela *Regra do Sábado Livre*: todo mês precisa manter pelo menos 1 sábado livre de eventos da igreja. Escolha outro dia ou mês, ou digite *menu* para recomeçar.`;
  }
  if (motivo === "dia_ocupado") {
    return `❌ O dia ${dataFormatada} já tem o evento "*${conflito.summary || "Evento sem título"}*" ocupando o dia (parcial ou integralmente). Escolha outro dia, ou digite *menu* para recomeçar.`;
  }
  if (motivo === "horario_conflito") {
    const inicio = moment.tz(conflito.start.dateTime, "America/Sao_Paulo").format("HH:mm");
    const fim = moment.tz(conflito.end.dateTime, "America/Sao_Paulo").format("HH:mm");
    return `❌ Esse horário conflita com o evento "*${conflito.summary || "Evento sem título"}*", das *${inicio}* às *${fim}*, no dia ${dataFormatada} (considerando 1h de intervalo antes/depois). Escolha outro horário, ou digite *menu* para recomeçar.`;
  }
  return `❌ O dia ${dataFormatada} não está disponível. Escolha outro dia, ou digite *menu* para recomeçar.`;
}

const DIAS_SEMANA = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];

/**
 * Consulta a disponibilidade de datas num determinado mês e dia da semana (ou todos),
 * calculando para cada data apenas os horários livres/disponíveis.
 *
 * REGRA DE PRIVACIDADE RIGOROSA:
 * Não inclui nem retorna nome, assunto, descrição ou departamento de eventos existentes.
 * Retorna apenas o status da data e a lista de janelas de horários livres.
 *
 * @param {object} params
 * @param {Array} params.eventos - Lista de eventos buscados nas agendas
 * @param {string} [params.evangelismoCalendarId] - Calendar ID do evangelismo (Sábado LIVRE)
 * @param {number} params.ano - Ano de consulta (ex: 2026)
 * @param {number} params.mes - Mês de 1 a 12
 * @param {number|string} params.diaSemanaFiltro - 0-6 (0=Dom, 1=Seg... 6=Sáb) ou "TODOS"
 * @param {moment.Moment} [params.agora] - Momento atual (para não mostrar horários passados)
 * @returns {Array<{ dataFormatada: string, diaSemanaNome: string, status: "livre"|"parcial"|"indisponivel", janelasLivres: Array<{ inicio: string, fim: string }> }>}
 */
function consultarDisponibilidadeMesDiaSemana({
  eventos = [],
  evangelismoCalendarId,
  ano,
  mes,
  diaSemanaFiltro,
  agora = moment.tz("America/Sao_Paulo"),
}) {
  const hojeSP = agora.clone().startOf("day");
  const isSabadoLivreEvangelismo = (ev) =>
    ev.calendarId === evangelismoCalendarId && ev.summary && ev.summary.toLowerCase().includes("sábado livre");

  const sabadosLivres = new Set(
    eventos
      .filter(isSabadoLivreEvangelismo)
      .map((ev) => moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day").format("YYYY-MM-DD"))
  );

  const dias = [];
  const cursor = moment.tz([ano, mes - 1, 1], "America/Sao_Paulo");
  const fimMes = cursor.clone().endOf("month");

  while (cursor.isSameOrBefore(fimMes, "day")) {
    const diaSemana = cursor.day(); // 0 a 6
    const correspondeDia = diaSemanaFiltro === "TODOS" || diaSemana === diaSemanaFiltro;
    const ehFuturoOuHoje = cursor.isSameOrAfter(hojeSP, "day");

    if (correspondeDia && ehFuturoOuHoje) {
      const dataStr = cursor.format("YYYY-MM-DD");
      const diaNum = cursor.date();
      const dataFormatada = cursor.format("DD/MM");
      const diaSemanaNome = DIAS_SEMANA[diaSemana];

      // 1. Sábado LIVRE?
      if (sabadosLivres.has(dataStr)) {
        dias.push({
          dataFormatada,
          diaSemanaNome,
          status: "indisponivel",
          janelasLivres: [],
        });
        cursor.add(1, "day");
        continue;
      }

      // 2. Eventos no dia
      const eventosNoDia = eventos.filter((ev) => {
        if (isSabadoLivreEvangelismo(ev)) return false;
        if (ev.status === "cancelled") return false;

        const evStart = moment.tz(ev.start.dateTime || ev.start.date, "America/Sao_Paulo").startOf("day");
        let evEnd;
        if (ev.start.date && !ev.start.dateTime) {
          if (ev.end?.date && moment.tz(ev.end.date, "America/Sao_Paulo").isAfter(evStart)) {
            evEnd = moment.tz(ev.end.date, "America/Sao_Paulo").subtract(1, "day").endOf("day");
          } else {
            evEnd = evStart.clone().endOf("day");
          }
        } else {
          evEnd = moment.tz(ev.end?.dateTime || ev.end?.date || ev.start.dateTime || ev.start.date, "America/Sao_Paulo").endOf("day");
        }
        return cursor.isBetween(evStart, evEnd, "day", "[]");
      });

      // 3. Evento de dia inteiro existente?
      const temEventoDiaInteiro = eventosNoDia.some((ev) => ev.start.date && !ev.start.dateTime);
      if (temEventoDiaInteiro) {
        dias.push({
          dataFormatada,
          diaSemanaNome,
          status: "indisponivel",
          janelasLivres: [],
        });
        cursor.add(1, "day");
        continue;
      }

      // 4. Sem eventos no dia: totalmente livre
      if (eventosNoDia.length === 0) {
        const isHoje = cursor.isSame(hojeSP, "day");
        const ehDomingo = cursor.day() === 0;
        const ehPrimeiroDomingo = ehDomingo && cursor.date() <= 7;

        let horaInicio = 7;
        let horaFim = 22;
        if (ehDomingo) {
          if (ehPrimeiroDomingo) {
            horaInicio = 13;
          } else {
            horaFim = 16;
          }
        }

        let inicioJanela = `${String(horaInicio).padStart(2, "0")}:00`;
        let fimJanela = `${String(horaFim).padStart(2, "0")}:00`;

        if (isHoje) {
          const horaAgora = agora.hour();
          const minutoAgora = agora.minute();
          if (horaAgora >= horaFim) {
            dias.push({
              dataFormatada,
              diaSemanaNome,
              status: "indisponivel",
              janelasLivres: [],
            });
            cursor.add(1, "day");
            continue;
          }
          if (horaAgora > horaInicio || (horaAgora === horaInicio && minutoAgora > 0)) {
            const proxMin = minutoAgora === 0 ? "00" : minutoAgora <= 30 ? "30" : "00";
            const proxH = minutoAgora > 30 ? horaAgora + 1 : horaAgora;
            if (proxH >= horaFim) {
              dias.push({
                dataFormatada,
                diaSemanaNome,
                status: "indisponivel",
                janelasLivres: [],
              });
              cursor.add(1, "day");
              continue;
            }
            inicioJanela = `${String(proxH).padStart(2, "0")}:${proxMin}`;
          }
        }

        dias.push({
          dataFormatada,
          diaSemanaNome,
          status: "livre",
          janelasLivres: [{ inicio: inicioJanela, fim: fimJanela }],
        });
        cursor.add(1, "day");
        continue;
      }

      // 5. Dia com eventos: calcular janelas livres
      let janelas = calcularJanelasLivres({
        eventosNoDia,
        ano,
        mes,
        dia: diaNum,
        inicioDiaHH: 7,
        fimDiaHH: 22,
      });

      // Se for hoje, filtrar horários já decorridos
      if (cursor.isSame(hojeSP, "day")) {
        const agoraMom = agora.clone();
        janelas = janelas
          .map((j) => {
            const jInicio = cursor.clone().set({ hour: Number(j.inicio.split(":")[0]), minute: Number(j.inicio.split(":")[1]) });
            const jFim = cursor.clone().set({ hour: Number(j.fim.split(":")[0]), minute: Number(j.fim.split(":")[1]) });
            if (jFim.isSameOrBefore(agoraMom)) return null;
            if (jInicio.isBefore(agoraMom)) {
              const minAgora = agoraMom.minute();
              const proxMin = minAgora === 0 ? "00" : minAgora <= 30 ? "30" : "00";
              const proxH = minAgora > 30 ? agoraMom.hour() + 1 : agoraMom.hour();
              return { inicio: `${String(proxH).padStart(2, "0")}:${proxMin}`, fim: j.fim };
            }
            return j;
          })
          .filter((j) => {
            if (!j) return false;
            const [h1, m1] = j.inicio.split(":").map(Number);
            const [h2, m2] = j.fim.split(":").map(Number);
            return (h2 * 60 + m2) - (h1 * 60 + m1) >= 30;
          });
      }

      if (janelas.length === 0) {
        dias.push({
          dataFormatada,
          diaSemanaNome,
          status: "indisponivel",
          janelasLivres: [],
        });
      } else {
        dias.push({
          dataFormatada,
          diaSemanaNome,
          status: "parcial",
          janelasLivres: janelas,
        });
      }
    }
    cursor.add(1, "day");
  }

  return dias;
}

/**
 * Formata o relatório de disponibilidade respeitando a regra estrita de privacidade:
 * nunca exibe títulos, assuntos ou detalhes de eventos já agendados.
 */
function formatarRelatorioDisponibilidade({ dias, mesNome, diaSemanaTexto }) {
  if (!dias || dias.length === 0) {
    return `📅 Não foram encontradas datas futuras para ${diaSemanaTexto} em ${mesNome}.\n\nDigite *menu* para voltar ao menu principal.`;
  }

  let msg = `🗓️ *Consulta de Disponibilidade — ${diaSemanaTexto} (${mesNome})*\n\n`;

  dias.forEach((item) => {
    msg += `📌 *${item.dataFormatada} (${item.diaSemanaNome}):*\n`;
    if (item.status === "livre") {
      const j = item.janelasLivres[0];
      if (j && j.inicio === "07:00" && j.fim === "22:00") {
        msg += `• ✅ Dia totalmente livre (07:00 às 22:00)\n\n`;
      } else if (j) {
        msg += `• ✅ Livre das ${j.inicio} às ${j.fim}\n\n`;
      } else {
        msg += `• ✅ Dia totalmente livre\n\n`;
      }
    } else if (item.status === "parcial") {
      msg += `• 🕒 Horários disponíveis:\n`;
      item.janelasLivres.forEach((j) => {
        msg += `  - ${j.inicio} às ${j.fim}\n`;
      });
      msg += `\n`;
    } else {
      msg += `• ❌ Sem horários disponíveis\n\n`;
    }
  });

  msg += `_Lembre-se: os horários consideram 1h de intervalo de segurança entre eventos._\n\nDigite *menu* para voltar ao menu principal.`;
  return msg;
}

module.exports = {
  verificarConflitoCultoDomingo,
  isEventoUsoSalao,
  obterStatusSabadosDoMes,
  verificarRegraSabadoLivreDoMes,
  calcularDisponibilidade,
  montarMensagemConflito,
  montarMensagemDatasDisponiveis,
  verificarDataEspecifica,
  calcularJanelasLivres,
  montarMensagemDataEspecificaBloqueada,
  consultarDisponibilidadeMesDiaSemana,
  formatarRelatorioDisponibilidade,
};
