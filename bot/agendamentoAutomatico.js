const moment = require("moment-timezone");

function formatarDataComAno(dataRaw, ano) {
  if (!dataRaw) return "";
  const s = String(dataRaw).trim();
  if (!s) return "";
  // ISO YYYY-MM-DD -> DD/MM/YYYY
  const matchIso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (matchIso) {
    return `${matchIso[3].padStart(2, "0")}/${matchIso[2].padStart(2, "0")}/${matchIso[1]}`;
  }
  if (s.includes("/")) {
    const partes = s.split("/");
    if (partes.length === 2) {
      return `${partes[0].padStart(2, "0")}/${partes[1].padStart(2, "0")}/${ano}`;
    }
    return s;
  }
  return `${s}/${ano}`;
}

// Monta o "resource" para a API do Google Calendar a partir dos dados da
// solicitação pendente. `ano` é calculado pelo chamador no momento da aprovação.
function montarResourceEvento(dados, ano) {
  const {
    evento,
    nomeEvento,
    rede,
    departamento,
    local,
    dia,
    mes,
    horarioInicio,
    horarioFim,
    isDiaInteiro,
    solicitanteNome,
    solicitanteId,
    responsavelNome,
    responsavelTelefone,
    cadastradoPor,
    tipoDuracao,
    dataInicio,
    dataFim,
    horaInicio,
    horaFim,
    descricao,
    dataFormatada,
    consecutivo,
    payload,
  } = dados || {};

  const tituloFinal = evento || nomeEvento || "Evento";
  const redeFinal = rede || departamento || "Geral";
  const respNome = responsavelNome || solicitanteNome;
  const respTel = responsavelTelefone || solicitanteId;

  let desc = descricao || `Agendado via Bot - Solicitado pela Rede: ${redeFinal}`;
  if (!descricao) {
    if (respNome) desc += `\n👤 Responsável: ${respNome}`;
    if (respTel) desc += `\n📞 Telefone: ${respTel}`;
    if (cadastradoPor) desc += `\n📝 Cadastrado por: ${cadastradoPor} (Secretaria)`;
  }

  const resource = {
    summary: tituloFinal,
    description: desc,
    location: local || "Comunidade Cristã Curados",
  };

  // Resolve datas consecutivas mesmo quando vierem aninhadas em consecutivo / payload.consecutivo (painel web)
  const consObj = consecutivo || payload?.consecutivo || {};
  const rawDataInicio = dataInicio || consObj.dataInicio || dados?.data_inicio_consecutivo || "";
  const rawDataFim = dataFim || consObj.dataFim || dados?.data_fim_consecutivo || "";
  const rawHoraInicio = horaInicio || consObj.horaInicio || dados?.hora_inicio_consecutivo || horarioInicio || "19:00";
  const rawHoraFim = horaFim || consObj.horaFim || dados?.hora_fim_consecutivo || horarioFim || "21:00";

  // Formato consecutivo (vários dias seguidos com horário de início e fim)
  if ((tipoDuracao === "consecutivo" || (rawDataInicio && rawDataFim)) && (rawDataInicio || dataFormatada)) {
    const dIniStr = formatarDataComAno(rawDataInicio || dataFormatada, ano);
    const dFimStr = formatarDataComAno(rawDataFim || rawDataInicio || dataFormatada, ano);
    const hIni = rawHoraInicio || "19:00";
    const hFim = rawHoraFim || "21:00";

    const start = moment.tz(`${dIniStr} ${hIni}`, ["D/M/YYYY HH:mm", "DD/MM/YYYY HH:mm"], "America/Sao_Paulo");
    let end = moment.tz(`${dFimStr} ${hFim}`, ["D/M/YYYY HH:mm", "DD/MM/YYYY HH:mm"], "America/Sao_Paulo");

    if (start.isValid()) {
      if (!end.isValid() || end.isSameOrBefore(start)) {
        end = start.clone().add(2, "hours");
      }
      resource.start = { dateTime: start.format(), timeZone: "America/Sao_Paulo" };
      resource.end = { dateTime: end.format(), timeZone: "America/Sao_Paulo" };
      return resource;
    }
  }

  let diaFinal = dia;
  let mesFinal = mes;
  let anoFinal = dados?.ano || ano;
  if ((!diaFinal || !mesFinal) && dataFormatada) {
    const dNorm = formatarDataComAno(dataFormatada, ano);
    const p = dNorm.split("/");
    if (p.length >= 2) {
      diaFinal = parseInt(p[0], 10);
      mesFinal = parseInt(p[1], 10);
      if (p[2]) anoFinal = parseInt(p[2], 10) || anoFinal;
    }
  }

  // Compatibilidade legada apenas para registros antigos/testes
  if (isDiaInteiro) {
    const start = moment.tz(`${diaFinal}/${mesFinal}/${anoFinal}`, "D/M/YYYY", "America/Sao_Paulo");
    const end = start.clone().add(1, "day");
    resource.start = { date: start.format("YYYY-MM-DD") };
    resource.end = { date: end.format("YYYY-MM-DD") };
  } else {
    const hIniUnico = horarioInicio || rawHoraInicio || "19:00";
    const hFimUnico = horarioFim || rawHoraFim || "21:30";
    const start = moment.tz(`${diaFinal}/${mesFinal}/${anoFinal} ${hIniUnico}`, "D/M/YYYY HH:mm", "America/Sao_Paulo");
    let end = moment.tz(`${diaFinal}/${mesFinal}/${anoFinal} ${hFimUnico}`, "D/M/YYYY HH:mm", "America/Sao_Paulo");
    // Se o término for menor ou igual ao início (ex: 22h às 01h), o evento atravessa a meia-noite
    if (end.isSameOrBefore(start)) {
      end = end.add(1, "day");
    }
    resource.start = { dateTime: start.format(), timeZone: "America/Sao_Paulo" };
    resource.end = { dateTime: end.format(), timeZone: "America/Sao_Paulo" };
  }

  return resource;
}

// Monta lista de resources quando o evento possui múltiplos blocos espalhados (conferências)
function montarResourcesMultiplosBlocos(dados, ano) {
  const blocos = Array.isArray(dados.blocos || dados.horarios) ? (dados.blocos || dados.horarios) : [];
  return blocos
    .filter((bloco) => bloco && bloco.data)
    .map((bloco, idx) => {
      const dataStr = formatarDataComAno(bloco.data, ano);
      const hIni = bloco.inicio || dados.horarioInicio || "19:00";
      const hFim = bloco.fim || dados.horarioFim || "21:30";
      const start = moment.tz(`${dataStr} ${hIni}`, ["D/M/YYYY HH:mm", "DD/MM/YYYY HH:mm"], "America/Sao_Paulo");
      let end = moment.tz(`${dataStr} ${hFim}`, ["D/M/YYYY HH:mm", "DD/MM/YYYY HH:mm"], "America/Sao_Paulo");
      if (end.isSameOrBefore(start)) {
        end = end.add(1, "day");
      }
      const rotulo = bloco.titulo || bloco.sessao || `Sessão ${idx + 1}`;
      const tituloBase = dados.evento || dados.nomeEvento || "Evento";

      return {
        summary: `${tituloBase} - ${rotulo}`,
        description: dados.descricao || `Sessão ${idx + 1} do evento ${tituloBase}\nSolicitado pela Rede: ${dados.rede || dados.departamento || "Geral"}`,
        location: dados.local || "Comunidade Cristã Curados",
        start: { dateTime: start.format(), timeZone: "America/Sao_Paulo" },
        end: { dateTime: end.format(), timeZone: "America/Sao_Paulo" }
      };
    });
}

// Monta o "resource" de patch para aplicar automaticamente uma alteração
// estruturada (horário, data, nome ou local) aprovada pela secretaria.
// Suporta requisições feitas via WhatsApp ou Painel de Gestão Web.
function montarResourcePatchAlteracao(dados) {
  if (!dados) return null;
  const campoRaw = String(dados.campo || "").toLowerCase().trim();
  let campo = campoRaw;
  if (campoRaw.includes("data")) campo = "data";
  else if (campoRaw.includes("horar") || campoRaw.includes("horár")) campo = "horario";
  else if (campoRaw.includes("local")) campo = "local";
  else if (campoRaw.includes("nome") || campoRaw.includes("titul") || campoRaw.includes("título")) campo = "nome";

  const novoNome = dados.novoNome || (campo === "nome" ? dados.novoValor : null);
  const novoLocal = dados.novoLocal || (campo === "local" ? dados.novoValor : null);

  if (campo === "nome" && novoNome) return { summary: String(novoNome).trim() };
  if (campo === "local" && novoLocal) return { location: String(novoLocal).trim() };
  if (campo !== "data" && campo !== "horario") return null;

  let novoDia = dados.novoDia;
  let novoMes = dados.novoMes;
  let novoAno = dados.novoAno;

  if (campo === "data" && (!novoDia || !novoMes) && dados.novoValor) {
    const match = String(dados.novoValor).trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
    if (match) {
      novoDia = parseInt(match[1], 10);
      novoMes = parseInt(match[2], 10);
      if (match[3]) novoAno = parseInt(match[3], 10);
    }
  }

  let novoHorarioInicio = dados.novoHorarioInicio;
  let novoHorarioFim = dados.novoHorarioFim;

  if (campo === "horario" && (!novoHorarioInicio || !novoHorarioFim) && dados.novoValor) {
    const partes = String(dados.novoValor).split(/às|-|a/i).map((s) => s.trim());
    if (partes.length >= 2) {
      novoHorarioInicio = partes[0];
      novoHorarioFim = partes[1];
    } else if (partes.length === 1 && partes[0]) {
      novoHorarioInicio = partes[0];
    }
  }

  const { isDiaInteiroOriginal, inicioOriginal, fimOriginal } = dados;

  if (isDiaInteiroOriginal) {
    // Evento de dia inteiro não tem horário pra mudar — só faz sentido mudar a data.
    if (campo !== "data" || !novoDia || !novoMes) return null;

    const ano = novoAno || (inicioOriginal ? moment.tz(inicioOriginal, "America/Sao_Paulo").year() : moment.tz("America/Sao_Paulo").year());
    const duracaoDias = inicioOriginal && fimOriginal ? Math.max(moment(fimOriginal).diff(moment(inicioOriginal), "days"), 1) : 1;
    const novoInicio = moment.tz(`${novoDia}/${novoMes}/${ano}`, "D/M/YYYY", "America/Sao_Paulo");

    return {
      start: { date: novoInicio.format("YYYY-MM-DD") },
      end: { date: novoInicio.clone().add(duracaoDias, "days").format("YYYY-MM-DD") },
    };
  }

  const duracaoMinutos = inicioOriginal && fimOriginal ? Math.max(moment(fimOriginal).diff(moment(inicioOriginal), "minutes"), 30) : 150;
  let novoInicio = inicioOriginal ? moment.tz(inicioOriginal, "America/Sao_Paulo") : moment.tz("America/Sao_Paulo");
  let novoFim;

  if (campo === "data") {
    if (!novoDia || !novoMes) return null;
    const ano = novoAno || novoInicio.year();
    novoInicio = novoInicio.clone().set({ date: novoDia, month: novoMes - 1, year: ano });
    novoFim = novoInicio.clone().add(duracaoMinutos, "minutes");
  } else {
    if (!novoHorarioInicio) return null;
    const [hInicio, mInicio] = novoHorarioInicio.split(":").map(Number);
    novoInicio = novoInicio.clone().set({ hour: hInicio, minute: mInicio, second: 0, millisecond: 0 });
    if (novoHorarioFim) {
      const [hFim, mFim] = novoHorarioFim.split(":").map(Number);
      novoFim = novoInicio.clone().set({ hour: hFim, minute: mFim, second: 0, millisecond: 0 });
      if (novoFim.isSameOrBefore(novoInicio)) {
        novoFim = novoFim.add(1, "day");
      }
    } else {
      novoFim = novoInicio.clone().add(duracaoMinutos, "minutes");
    }
  }

  return {
    start: { dateTime: novoInicio.format(), timeZone: "America/Sao_Paulo" },
    end: { dateTime: novoFim.format(), timeZone: "America/Sao_Paulo" },
  };
}

module.exports = { montarResourceEvento, montarResourcesMultiplosBlocos, montarResourcePatchAlteracao };
