process.env.TZ = "America/Sao_Paulo";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { montarResourceEvento } = require("../bot/agendamentoAutomatico");

function dadosExemplo(overrides = {}) {
  return {
    solicitanteId: "5511999999999@c.us",
    evento: "Encontro de Casais",
    rede: "Rede de Casais",
    dia: 18,
    mes: 7,
    horarioInicio: "19:30",
    horarioFim: "21:00",
    isDiaInteiro: false,
    ...overrides,
  };
}

test("montarResourceEvento: evento com horário", () => {
  const resource = montarResourceEvento(dadosExemplo(), 2026);
  assert.equal(resource.summary, "Encontro de Casais");
  assert.match(resource.description, /Agendado via Bot - Solicitado pela Rede: Rede de Casais/);
  assert.match(resource.description, /Telefone: 5511999999999/);
  assert.equal(resource.location, "Comunidade Cristã Curados");
  assert.equal(resource.start.dateTime, "2026-07-18T19:30:00-03:00");
  assert.equal(resource.end.dateTime, "2026-07-18T21:00:00-03:00");
  assert.equal(resource.start.timeZone, "America/Sao_Paulo");
});

test("montarResourceEvento: evento de dia inteiro usa 'date' e fim exclusivo (dia seguinte)", () => {
  const resource = montarResourceEvento(dadosExemplo({ isDiaInteiro: true, dia: 18, mes: 7 }), 2026);
  assert.equal(resource.start.date, "2026-07-18");
  assert.equal(resource.end.date, "2026-07-19");
  assert.equal(resource.start.dateTime, undefined);
});

test("montarResourceEvento: usa o ano recebido como parâmetro, não um ano fixo", () => {
  const resource2027 = montarResourceEvento(dadosExemplo(), 2027);
  assert.match(resource2027.start.dateTime, /^2027-07-18/);
});

test("montarResourceEvento: evento consecutivo criado via painel web (com datas em payload.consecutivo ou sem dataInicio) não lança TypeError", () => {
  const dadosWebConsecutivo = {
    evento: "Acampamento de Verão",
    rede: "Rede Ruach",
    tipoDuracao: "consecutivo",
    dia: 10,
    mes: 1,
    ano: 2027,
    horarioInicio: "19:00",
    horarioFim: "17:00",
    payload: {
      consecutivo: {
        dataInicio: "10/01/2027",
        dataFim: "12/01/2027",
        horaInicio: "19:00",
        horaFim: "17:00",
      },
    },
  };
  const res = montarResourceEvento(dadosWebConsecutivo, 2027);
  assert.equal(res.summary, "Acampamento de Verão");
  assert.equal(res.start.dateTime, "2027-01-10T19:00:00-03:00");
  assert.equal(res.end.dateTime, "2027-01-12T17:00:00-03:00");

  // Mesmo se dataInicio e dataFim vierem completamente undefined com tipoDuracao = consecutivo, faz fallback sem crash
  const dadosSemDataInicio = {
    evento: "Conferência Sem DataInicio",
    rede: "Geral",
    tipoDuracao: "consecutivo",
    dia: 15,
    mes: 12,
    horarioInicio: "19:00",
    horarioFim: "21:30",
  };
  const resFallback = montarResourceEvento(dadosSemDataInicio, 2026);
  assert.equal(resFallback.start.dateTime, "2026-12-15T19:00:00-03:00");
  assert.equal(resFallback.end.dateTime, "2026-12-15T21:30:00-03:00");
});
