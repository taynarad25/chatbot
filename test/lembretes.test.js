const os = require("os");
const path = require("path");
const fs = require("fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatbot-lembretes-test-"));
process.env.DB_PATH = path.join(tmpDir, "lembretes.db");
process.env.NODE_ENV = "test";

const originalFetch = globalThis.fetch;
const inMemorySheetLogs = new Set();
globalThis.fetch = async (url, opts = {}) => {
  const urlStr = String(url || "");
  if (urlStr.includes("script.google.com") && opts?.body) {
    try {
      const body = JSON.parse(opts.body);
      if (body.action === "verificar_envio") {
        const chave = `${body.tipo}|${body.destinatario}|${body.periodo}`;
        return {
          ok: true,
          status: 200,
          json: async () => ({ enviado: inMemorySheetLogs.has(chave) }),
          text: async () => JSON.stringify({ enviado: inMemorySheetLogs.has(chave) })
        };
      }
      if (body.action === "registrar_envio") {
        const chave = `${body.tipo}|${body.destinatario}|${body.periodo}`;
        inMemorySheetLogs.add(chave);
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, status: "success" }),
          text: async () => JSON.stringify({ ok: true, status: "success" })
        };
      }
    } catch (_) {}
  }
  if (typeof originalFetch === "function") {
    return originalFetch(url, opts);
  }
  return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => "{}" };
};

const { test, after } = require("node:test");
const assert = require("node:assert/strict");

after(() => {
  globalThis.fetch = originalFetch;
});

const db = require("../db");
const {
  montarMensagemLembrete,
  montarMensagemLembreteMultimidia,
  montarMensagemConfirmacaoAtendimento,
  montarMensagemConfirmacaoReuniao,
  montarMensagemAgendaQuinzenalSecretarias,
  ehEnsaio,
  ehEnsaioEpifania,
  ehReuniao,
  ehAtendimentoPastoral,
  formatarDataBrasil,
  formatarHoraBrasil,
  formatarJidWhatsApp,
  buscarLembreteEnviado,
  registrarLembreteEnviado,
  obterUltimaExecucaoRotina,
  registrarExecucaoRotina,
  iniciarAgendadorLembretes,
  processarLembretesEventos,
  processarLembretesDivulgacaoMultimidia,
  processarEnvioAgendaSecretarias,
  processarLembretesItensADefinir,
  extrairDatasEvento,
  normalizarDataParaIso,
} = require("../bot/lembretes");
const { salvarFormularioEvento } = require("../bot/formularioEvento");
const { addLider, removeLider, listLideres, obterLideresPorDepartamento, obterUsuarioPorTelefone } = require("../web/lideres");
const { createMessageHandler } = require("../bot/messageHandler");

after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});

test("formatarDataBrasil formata datas ISO ou YYYY-MM-DD para DD/MM/AAAA", () => {
  assert.equal(formatarDataBrasil("2026-09-23"), "23/09/2026");
  assert.equal(formatarDataBrasil("2026-09-23T19:30:00-03:00"), "23/09/2026");
  assert.equal(formatarDataBrasil(""), "");
});

test("formatarJidWhatsApp limpa caracteres e garante sufixo @c.us", () => {
  assert.equal(formatarJidWhatsApp("+55 (11) 98888-7777"), "5511988887777@c.us");
  assert.equal(formatarJidWhatsApp("5511988887777@c.us"), "5511988887777@c.us");
  assert.equal(formatarJidWhatsApp(""), "");
});

test("montarMensagemLembrete inclui aviso de 5 dias, dados do evento, perguntas e link do doc", () => {
  const msg = montarMensagemLembrete({
    nomeLider: "Gabriel",
    evento: "Culto de Jovens Epifania",
    data: "2026-09-23",
    horario: "19:30",
    local: "Templo Sede",
    departamento: "Epifania",
    docUrl: "https://docs.google.com/document/d/12345/edit",
    diasRestantes: 5,
  });

  assert.match(msg, /🔔 \*Lembrete de Evento Se Aproximando!\*/);
  assert.match(msg, /Olá, \*Gabriel\*!/);
  assert.match(msg, /Faltam \*5 dias\*/);
  assert.match(msg, /📅 \*Evento:\* Culto de Jovens Epifania/);
  assert.match(msg, /🏢 \*Departamento\/Ministério:\* Epifania/);
  assert.match(msg, /📆 \*Data:\* 23\/09\/2026/);
  assert.match(msg, /⏰ \*Horário:\* 19:30/);
  assert.match(msg, /📍 \*Local:\* Templo Sede/);
  assert.match(msg, /Está tudo certo com os preparativos e alinhamentos\?/);
  assert.match(msg, /Gostaria de adicionar mais alguma informação ao evento ou realizar alguma alteração\?/);
  assert.match(msg, /📄 \*Formulário de Agendamento Preenchido[!\:]\*/);
  assert.match(msg, /https:\/\/docs\.google\.com\/document\/d\/12345\/edit/);
});

test("montarMensagemLembrete omite seção de formulário quando docUrl não existe", () => {
  const msg = montarMensagemLembrete({
    nomeLider: "Líder Ana",
    evento: "Ensaio de Louvor",
    data: "2026-09-23",
    horario: "20:00",
    departamento: "Rede Ruach",
    docUrl: "",
    diasRestantes: 5,
  });

  assert.match(msg, /Faltam \*5 dias\*/);
  assert.match(msg, /Rede Ruach/);
  assert.doesNotMatch(msg, /Formulário de Agendamento Preenchido/);
});

test("registrarLembreteEnviado e buscarLembreteEnviado garantem idempotência", () => {
  const eventoId = "ev-teste-123";
  const tipo = "5_dias_antes";

  assert.equal(buscarLembreteEnviado(eventoId, tipo), undefined);

  const res1 = registrarLembreteEnviado(eventoId, tipo, "5511999990001");
  assert.equal(res1, true);

  const salvo = buscarLembreteEnviado(eventoId, tipo);
  assert.ok(salvo);
  assert.equal(salvo.eventoId, eventoId);
  assert.equal(salvo.tipo, tipo);
  assert.equal(salvo.destinatario, "5511999990001");

  // Inserção duplicada deve falhar sem quebrar
  const res2 = registrarLembreteEnviado(eventoId, tipo, "5511999990001");
  assert.equal(res2, false);
});

test("processarLembretesEventos envia mensagem ao líder solicitante via formulário e evita duplicatas", async () => {
  // Cadastra líder
  addLider({
    nome: "Marcos Líder",
    telefone: "5511911112222",
    cargos: ["lider"],
    departamento: "Epifania",
  });

  // Salva formulário preenchido
  salvarFormularioEvento({
    evento: "Vigília Jovem Epifania",
    departamento: "Epifania",
    data: "23/09/2026",
    solicitanteId: "5511911112222",
    payload: { nomeSolicitante: "Marcos Líder" },
    docUrl: "https://docs.google.com/doc/vigilia-epifania",
  });

  // Data base do teste: 2026-09-18. 5 dias à frente: 2026-09-23
  const dataBase = new Date("2026-09-18T10:00:00.000Z");

  const eventosFalsos = [
    {
      id: "google-ev-vigilia-01",
      summary: "Vigília Jovem Epifania",
      start: { dateTime: "2026-09-23T22:00:00-03:00" },
      location: "Templo Central",
      calendarId: "cal-epifania",
    },
  ];

  const mensagensEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensEnviadas.push({ to, txt });
    },
  };

  const resultado1 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosFalsos,
    agendasParaLer: ["cal-evangelismo", "cal-epifania"],
    diasAntecedencia: 5,
    dataBase,
  });

  assert.equal(resultado1.processados, 1);
  assert.equal(resultado1.enviados, 1);
  assert.equal(mensagensEnviadas.length, 1);

  const msg = mensagensEnviadas[0];
  assert.equal(msg.to, "5511911112222@c.us");
  assert.match(msg.txt, /Vigília Jovem Epifania/);
  assert.match(msg.txt, /Marcos Líder/);
  assert.match(msg.txt, /https:\/\/docs\.google\.com\/doc\/vigilia-epifania/);
  assert.match(msg.txt, /Faltam \*5 dias\*/);

  // Segunda execução para o mesmo evento: NÃO deve enviar novamente (idempotência)
  const resultado2 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosFalsos,
    agendasParaLer: ["cal-evangelismo", "cal-epifania"],
    diasAntecedencia: 5,
    dataBase,
  });

  assert.equal(resultado2.enviados, 0);
  assert.equal(mensagensEnviadas.length, 1, "Não deve enviar mensagem duplicada");
});

test("processarLembretesEventos localiza líder por departamento quando não há formulário", async () => {
  // Cadastra líder do departamento Evangelismo
  addLider({
    nome: "Lucas Evangelismo",
    telefone: "5511933334444",
    cargos: ["lider"],
    departamento: "Evangelismo",
  });

  const dataBase = new Date("2026-09-18T10:00:00.000Z");

  // Evento no calendário do Evangelismo (agendaIndex 0)
  const eventosFalsos = [
    {
      id: "google-ev-evangelismo-01",
      summary: "Ação de Evangelismo no Bairro",
      start: { dateTime: "2026-09-23T15:00:00-03:00" },
      location: "Praça Central",
      calendarId: "cal-evangelismo",
    },
  ];

  const mensagensEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensEnviadas.push({ to, txt });
    },
  };

  const resultado = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosFalsos,
    agendasParaLer: ["cal-evangelismo", "cal-epifania"],
    diasAntecedencia: 5,
    dataBase,
  });

  assert.equal(resultado.enviados, 1);
  assert.equal(mensagensEnviadas.length, 1);
  assert.equal(mensagensEnviadas[0].to, "5511933334444@c.us");
  assert.match(mensagensEnviadas[0].txt, /Lucas Evangelismo/);
  assert.match(mensagensEnviadas[0].txt, /Evangelismo/);
});

test("Pastor com cargo adicional 'lider' recebe lembretes ministeriais, mas não vê menu líder", async () => {
  // Cadastra pastor que também é líder do departamento Seeds
  addLider({
    nome: "Pr. André Seeds",
    telefone: "5511955556666",
    cargos: ["pastor", "lider"],
    departamento: "Projeto Social Seeds",
  });

  // 1. Verifica busca por departamento para lembretes
  const lideresSeeds = obterLideresPorDepartamento("Projeto Social Seeds");
  assert.ok(lideresSeeds.some((l) => l.telefone === "5511955556666"));

  // 2. Disparo de lembrete para evento Seeds
  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventosFalsos = [
    {
      id: "google-ev-seeds-01",
      summary: "Distribuição de Alimentos Seeds",
      start: { dateTime: "2026-09-23T09:00:00-03:00" },
      location: "Sede",
      calendarId: "cal-seeds",
    },
  ];

  const mensagensEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensEnviadas.push({ to, txt });
    },
  };

  // Agenda index de Seeds é 4: REDES[3].agendaIndex = 4
  const agendas = ["c0", "c1", "c2", "c3", "cal-seeds"];
  await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosFalsos,
    agendasParaLer: agendas,
    diasAntecedencia: 5,
    dataBase,
  });

  assert.equal(mensagensEnviadas.length, 1);
  assert.equal(mensagensEnviadas[0].to, "5511955556666@c.us");
  assert.match(mensagensEnviadas[0].txt, /Pr\. André Seeds/);

  // 3. No bot do WhatsApp, Pr. André NÃO deve ver opção 7 (Área do Líder)
  const respostas = [];
  const handleMessage = createMessageHandler({
    client: fakeClient,
    calendar: {},
    agendasParaLer: agendas,
    lideres: [],
    etapas: {},
    buscarEventos: async () => [],
    listLideres: () => listLideres(),
  });

  await handleMessage({
    from: "5511955556666@c.us",
    body: "olá",
    id: { _serialized: "msg-pastor-lider" },
    getContact: async () => ({ id: { _serialized: "5511955556666@c.us" }, pushname: "Pr. André" }),
    reply: async (txt) => {
      respostas.push(txt);
      return txt;
    },
  });

  assert.equal(respostas.length, 1);
  assert.match(respostas[0], /7️⃣ Área Pastoral/);
  assert.doesNotMatch(respostas[0], /7️⃣ Área do Líder/, "Pastor com função líder não deve ver o menu líder");
});

test("Diretor com cargo adicional 'lider' recebe lembretes, mas só vê opção 9 (Área da Direção)", async () => {
  addLider({
    nome: "Diretor Fernando",
    telefone: "5511944443333",
    cargos: ["diretor", "lider"],
    departamento: "Rede de Homens",
  });

  const lideresHomens = obterLideresPorDepartamento("Rede de Homens");
  assert.ok(lideresHomens.some((l) => l.telefone === "5511944443333"));

  const respostas = [];
  const handleMessage = createMessageHandler({
    client: {},
    calendar: {},
    agendasParaLer: [],
    lideres: [],
    etapas: {},
    buscarEventos: async () => [],
    listLideres: () => listLideres(),
  });

  await handleMessage({
    from: "5511944443333@c.us",
    body: "paz",
    id: { _serialized: "msg-diretor-lider" },
    getContact: async () => ({ id: { _serialized: "5511944443333@c.us" }, pushname: "Fernando" }),
    reply: async (txt) => {
      respostas.push(txt);
      return txt;
    },
  });

  assert.equal(respostas.length, 1);
  assert.match(respostas[0], /7️⃣ Área da Direção/);
  assert.doesNotMatch(respostas[0], /7️⃣ Área do Líder/, "Diretor com função líder não deve ver o menu líder");
  assert.doesNotMatch(respostas[0], /7️⃣ Área Pastoral/);
});

test("Líder de múltiplos departamentos recebe avisos de eventos de qualquer um de seus departamentos", async () => {
  addLider({
    nome: "Sara Multi-Ministério",
    telefone: "5511922223333",
    cargos: ["lider"],
    departamentos: ["Epifania", "Rede Kids", "Intercessão"],
  });

  const usuario = obterUsuarioPorTelefone("5511922223333");
  assert.deepEqual(usuario.departamentos, ["Epifania", "Rede Kids", "Intercessão"]);

  // Deve ser encontrada ao buscar por qualquer um dos três departamentos
  assert.ok(obterLideresPorDepartamento("Epifania").some((l) => l.telefone === "5511922223333"));
  assert.ok(obterLideresPorDepartamento("Rede Kids").some((l) => l.telefone === "5511922223333"));
  assert.ok(obterLideresPorDepartamento("Intercessão").some((l) => l.telefone === "5511922223333"));
  // Não deve ser encontrada em departamento onde não atua
  assert.ok(!obterLideresPorDepartamento("Rede de Homens").some((l) => l.telefone === "5511922223333"));

  // Dispara lembrete para evento da Rede Kids
  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventosKids = [
    {
      id: "google-ev-kids-01",
      summary: "Encontro Especial Rede Kids",
      start: { dateTime: "2026-09-23T14:00:00-03:00" },
      location: "Sala Kids",
      calendarId: "cal-kids",
    },
  ];

  const mensagens = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagens.push({ to, txt });
    },
  };

  await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosKids,
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase,
  });

  assert.equal(mensagens.length, 1);
  assert.equal(mensagens[0].to, "5511922223333@c.us");
  assert.match(mensagens[0].txt, /Sara Multi-Ministério/);
  assert.match(mensagens[0].txt, /Rede Kids/);
});

test("Ensaios: não envia mensagem de lembrete/confirmação para ensaios", async () => {
  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventosEnsaio = [
    {
      id: "google-ev-ensaio-01",
      summary: "Ensaio Geral da Epifania",
      start: { dateTime: "2026-09-23T19:00:00-03:00" },
      calendarId: "fc012c51d15e9b272d4f955f504df24d816277da10194302f0ac1f04ae997e81@group.calendar.google.com",
    },
    {
      id: "google-ev-ensaio-02",
      summary: "Ensaio de Teatro e Dança",
      start: { dateTime: "2026-09-19T15:00:00-03:00" },
      calendarId: "cal-outro",
    },
  ];

  const mensagens = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagens.push({ to, txt });
    },
  };

  // Testa para 5 dias antes
  const res5 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosEnsaio,
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase,
  });

  // Testa para 1 dia antes
  const res1 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosEnsaio,
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase,
  });

  assert.equal(res5.enviados, 0, "Não deve enviar mensagem para ensaio de 5 dias");
  assert.equal(res1.enviados, 0, "Não deve enviar mensagem para ensaio de 1 dia");
  assert.equal(mensagens.length, 0, "Nenhuma mensagem deve ser enviada para ensaios");
});

test("Reuniões: envia mensagem de confirmação direta apenas 1 dia antes", async () => {
  addLider({
    nome: "Carlos Homens",
    telefone: "5511977778888",
    cargos: ["lider"],
    departamento: "Rede de Homens",
  });

  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventoReuniao = [
    {
      id: "google-ev-reuniao-01",
      summary: "Reunião de Alinhamento - Rede de Homens",
      start: { dateTime: "2026-09-19T20:00:00-03:00" },
      calendarId: "b8f01bfd149139d388080ec63176c2556e6e1aedce184b84d37671c3d082d238@group.calendar.google.com",
    },
  ];

  const mensagens = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagens.push({ to, txt });
    },
  };

  // Na rodada de 5 dias antes: Reuniões são ignoradas
  const res5 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventoReuniao,
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase,
  });
  assert.equal(res5.enviados, 0);

  // Na rodada de 1 dia antes: Reuniões são enviadas com pergunta direta
  const res1 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventoReuniao,
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase,
  });
  assert.ok(res1.enviados >= 1);
  assert.ok(mensagens.length >= 1);
  assert.match(mensagens[0].txt, /Passando para saber: a sua reunião/);
  assert.match(mensagens[0].txt, /está confirmada\?/);
  assert.doesNotMatch(mensagens[0].txt, /Lembrete de Evento Se Aproximando/);
  assert.doesNotMatch(mensagens[0].txt, /Formulário de Agendamento Preenchido/);
});

test("Atendimento Pastoral: envia mensagem de confirmação direta apenas 1 dia antes", async () => {
  addLider({
    nome: "Renata Membro",
    telefone: "5511966667777",
    cargos: ["membro"],
    departamento: "Geral",
  });

  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventoPastoral = [
    {
      id: "google-ev-pastoral-01",
      summary: "Atendimento Pastoral - Renata Membro",
      start: { dateTime: "2026-09-19T14:30:00-03:00" },
      calendarId: "0a55126694643f39944faf173fe3acd127b2a52074c6ecc9e9ed4dc23edf8b57@group.calendar.google.com",
    },
  ];

  const mensagens = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagens.push({ to, txt });
    },
  };

  // Na rodada de 5 dias antes: Atendimentos são ignorados
  const res5 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventoPastoral,
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase,
  });
  assert.equal(res5.enviados, 0);

  // Na rodada de 1 dia antes: Atendimentos são enviados com mensagem enxuta
  const res1 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventoPastoral,
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase,
  });
  assert.equal(res1.enviados, 1);
  assert.equal(mensagens.length, 1);
  // OBRIGATÓRIO: enviada para o pastor no privado (@c.us), nunca para o grupo (@g.us)
  assert.equal(mensagens[0].to, "5511955556666@c.us");
  assert.doesNotMatch(mensagens[0].to, /@g\.us/);
  assert.match(mensagens[0].txt, /Passando para saber: o atendimento pastoral/);
  assert.match(mensagens[0].txt, /está confirmado\?/);
  assert.doesNotMatch(mensagens[0].txt, /Lembrete de Evento Se Aproximando/);
});

test("Atendimento Pastoral: confirmação é enviada para o pastor que a marcou via banco e nunca no grupo", async () => {
  const { registrarAgendamentoPastoral } = require("../bot/lembretes");
  registrarAgendamentoPastoral({
    eventoId: "ev-pastoral-gabriel",
    pastorTelefone: "5511988887777",
    pastorNome: "Pastor Gabriel",
    discipulo: "Marcos Ferreira",
    dataHora: "19/09 16:00",
  });

  const dataBase = new Date("2026-09-18T10:00:00.000Z");
  const eventoPastoral = [
    {
      id: "ev-pastoral-gabriel",
      summary: "Atendimento Pastoral - Marcos Ferreira",
      start: { dateTime: "2026-09-19T16:00:00-03:00" },
      calendarId: "0a55126694643f39944faf173fe3acd127b2a52074c6ecc9e9ed4dc23edf8b57@group.calendar.google.com",
    },
  ];

  const mensagens = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagens.push({ to, txt });
    },
  };

  const res = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventoPastoral,
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase,
  });

  assert.equal(res.enviados, 1);
  assert.equal(mensagens.length, 1);
  assert.equal(mensagens[0].to, "5511988887777@c.us"); // Enviado exclusivamente para o pastor que marcou
  assert.doesNotMatch(mensagens[0].to, /@g\.us/); // NUNCA no grupo
  assert.match(mensagens[0].txt, /Olá, \*Pastor Gabriel\*! Tudo bem\?/);
  assert.match(mensagens[0].txt, /o atendimento pastoral com \*Marcos Ferreira\* agendado para amanhã \(19\/09\/2026 às \*16:00\*\) está confirmado\?/);
});

test("montarMensagemLembreteMultimidia formata detalhes de demanda e contatos de líder para a equipe de multimídia", () => {
  const msg = montarMensagemLembreteMultimidia({
    evento: "Retiro de Jovens Epifania",
    departamento: "Epifania",
    dataEvento: "2026-10-25",
    horario: "19:00 às 22:00",
    local: "Acampamento Betel",
    dataDivulgacao: "2026-10-15",
    diasRestantes: 5,
    nomeLider: "Lucas Santos",
    telefoneLider: "5511999991111",
    tema: "Firmes na Rocha",
    versiculo: "1 Co 15:58",
    cores: "Azul marinho e dourado",
    midias: "Flyer feed, stories e vídeo teaser",
    canais: "Instagram e Telão do culto",
    docUrl: "https://docs.google.com/document/d/doc-retiro-123",
  });

  assert.match(msg, /LEMBRETE DE DIVULGAÇÃO - MULTIMÍDIAS/);
  assert.match(msg, /Faltam \*5 dias\* para a data máxima de início da divulgação do evento!/);
  assert.match(msg, /Retiro de Jovens Epifania/);
  assert.match(msg, /Epifania/);
  assert.match(msg, /25\/10\/2026/);
  assert.match(msg, /15\/10\/2026/);
  assert.match(msg, /Lucas Santos \(5511999991111\)/);
  assert.match(msg, /Firmes na Rocha/);
  assert.match(msg, /1 Co 15:58/);
  assert.match(msg, /Azul marinho e dourado/);
  assert.match(msg, /Flyer feed, stories e vídeo teaser/);
  assert.match(msg, /Instagram e Telão do culto/);
  assert.match(msg, /https:\/\/docs\.google\.com\/document\/d\/doc-retiro-123/);
});

test("processarLembretesDivulgacaoMultimidia: envia lembrete ao grupo MULTIMÍDIAS com 5 dias e 3 dias antes", async () => {
  const dataEvento = "2026-11-20";
  const dataDivulgacao = "2026-11-10";

  salvarFormularioEvento({
    evento: "Noite de Louvor e Adoração",
    departamento: "Rede Ruach",
    data: "20/11/2026",
    dataMaximaDivulgacao: dataDivulgacao,
    solicitanteId: "5511988882222",
    payload: {
      nome_lider: "Renata Louvor",
      departamento: "Rede Ruach",
      data: "20/11/2026",
      horario_inicio: "19:30",
      horario_termino: "22:00",
      tema: "Mais Perto de Ti",
      estilo: "Flyer stories",
      prazo_imagem: "Instagram",
      data_maxima_divulgacao: "10/11/2026",
    },
    docUrl: "https://docs.google.com/document/d/louvor-doc",
  });

  const mensagensMultimidia = [];
  const fakeNotificar = async (client, msg) => {
    mensagensMultimidia.push(msg);
  };

  // 1. Teste de 5 dias antes (data base: 2026-11-05)
  const dataBase5 = new Date("2026-11-05T12:00:00.000Z");
  const res5 = await processarLembretesDivulgacaoMultimidia({
    client: {},
    diasAntecedencia: 5,
    dataBase: dataBase5,
    notificarFn: fakeNotificar,
  });

  assert.equal(res5.enviados, 1);
  assert.equal(mensagensMultimidia.length, 1);
  assert.match(mensagensMultimidia[0], /Faltam \*5 dias\*/);
  assert.match(mensagensMultimidia[0], /Noite de Louvor e Adoração/);
  assert.match(mensagensMultimidia[0], /Renata Louvor/);
  assert.match(mensagensMultimidia[0], /Mais Perto de Ti/);

  // Idempotência para 5 dias
  const res5Dup = await processarLembretesDivulgacaoMultimidia({
    client: {},
    diasAntecedencia: 5,
    dataBase: dataBase5,
    notificarFn: fakeNotificar,
  });
  assert.equal(res5Dup.enviados, 0, "não deve enviar novamente o lembrete de 5 dias");
  assert.equal(mensagensMultimidia.length, 1);

  // 2. Teste de 3 dias antes (data base: 2026-11-07)
  const dataBase3 = new Date("2026-11-07T12:00:00.000Z");
  const res3 = await processarLembretesDivulgacaoMultimidia({
    client: {},
    diasAntecedencia: 3,
    dataBase: dataBase3,
    notificarFn: fakeNotificar,
  });

  assert.equal(res3.enviados, 1);
  assert.equal(mensagensMultimidia.length, 2);
  assert.match(mensagensMultimidia[1], /Faltam \*3 dias\*/);
  assert.match(mensagensMultimidia[1], /Noite de Louvor e Adoração/);

  // Idempotência para 3 dias
  const res3Dup = await processarLembretesDivulgacaoMultimidia({
    client: {},
    diasAntecedencia: 3,
    dataBase: dataBase3,
    notificarFn: fakeNotificar,
  });
  assert.equal(res3Dup.enviados, 0, "não deve enviar novamente o lembrete de 3 dias");
  assert.equal(mensagensMultimidia.length, 2);
});

test("processarLembretesEventos: envia lembrete de confirmação de evento ao líder faltando 3 dias", async () => {
  const NUMERO_LIDER_3DIAS = "5511977770003";
  addLider({
    nome: "Tiago Líder",
    telefone: NUMERO_LIDER_3DIAS,
    cargos: ["lider"],
    departamento: "Rede de Homens",
  });

  salvarFormularioEvento({
    evento: "Café com Deus Homens",
    departamento: "Rede de Homens",
    data: "23/09/2026",
    solicitanteId: NUMERO_LIDER_3DIAS,
    payload: {
      nome_lider: "Tiago Líder",
      departamento: "Rede de Homens",
    },
  });

  const dataBase = new Date("2026-09-20T10:00:00.000Z");
  // Faltando 3 dias: 2026-09-23
  const eventosAgenda = [
    {
      id: "ev-homens-3dias",
      summary: "Café com Deus Homens",
      start: { dateTime: "2026-09-23T08:00:00-03:00" },
      calendarId: "agenda-homens",
    },
  ];

  const mensagensLider = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensLider.push({ to, txt });
    },
  };

  const res = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosAgenda,
    agendasParaLer: [],
    diasAntecedencia: 3,
    dataBase,
  });

  assert.equal(res.enviados, 1);
  assert.equal(mensagensLider.length, 1);
  assert.equal(mensagensLider[0].to, `${NUMERO_LIDER_3DIAS}@c.us`);
  assert.match(mensagensLider[0].txt, /Faltam \*3 dias\* para a realização do seu evento:/);
  assert.match(mensagensLider[0].txt, /Café com Deus Homens/);
});

test("processarLembretesEventos: faltando 5 dias inclui docUrl e envia cópia à secretaria; faltando 3 dias não inclui docUrl e envia cópia à secretaria", async () => {
  const NUMERO_LIDER_COMPARACAO = "5511977770099";
  addLider({
    nome: "Lucas Lider",
    telefone: NUMERO_LIDER_COMPARACAO,
    cargos: ["lider"],
    departamento: "Rede de Jovens",
  });

  salvarFormularioEvento({
    evento: "Luau da Juventude",
    departamento: "Rede de Jovens",
    data: "25/09/2026",
    solicitanteId: NUMERO_LIDER_COMPARACAO,
    docUrl: "https://docs.google.com/document/d/luau-doc-123/edit",
    payload: {
      nome_lider: "Lucas Lider",
      departamento: "Rede de Jovens",
    },
  });

  const eventosAgenda = [
    {
      id: "ev-luau-5dias",
      summary: "Luau da Juventude",
      start: { dateTime: "2026-09-25T19:00:00-03:00" },
      calendarId: "agenda-jovens",
    },
  ];

  const enviadasLider5d = [];
  const avisosSecretaria5d = [];
  const fakeClient5d = {
    sendMessage: async (to, txt) => {
      enviadasLider5d.push({ to, txt });
    },
  };
  const fakeNotificarSecretaria5d = async (c, txt) => {
    avisosSecretaria5d.push(txt);
  };

  // Teste 1: Faltando 5 dias (dataBase: 2026-09-20 -> evento: 2026-09-25)
  await processarLembretesEventos({
    client: fakeClient5d,
    buscarEventos: async () => eventosAgenda,
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-09-20T10:00:00.000Z"),
    notificarSecretariaFn: fakeNotificarSecretaria5d,
  });

  assert.equal(enviadasLider5d.length, 1);
  assert.match(enviadasLider5d[0].txt, /Faltam \*5 dias\*/);
  assert.match(enviadasLider5d[0].txt, /Formulário de Agendamento Preenchido/);
  assert.match(enviadasLider5d[0].txt, /https:\/\/docs\.google\.com\/document\/d\/luau-doc-123\/edit/);
  assert.equal(avisosSecretaria5d.length, 1);
  assert.match(avisosSecretaria5d[0], /Aviso à Secretaria - Lembrete de Evento/);
  assert.match(avisosSecretaria5d[0], /Formulário Anexado:/);

  // Teste 2: Faltando 3 dias (dataBase: 2026-09-22 -> evento: 2026-09-25)
  const enviadasLider3d = [];
  const avisosSecretaria3d = [];
  const fakeClient3d = {
    sendMessage: async (to, txt) => {
      enviadasLider3d.push({ to, txt });
    },
  };
  const fakeNotificarSecretaria3d = async (c, txt) => {
    avisosSecretaria3d.push(txt);
  };

  await processarLembretesEventos({
    client: fakeClient3d,
    buscarEventos: async () => eventosAgenda,
    agendasParaLer: [],
    diasAntecedencia: 3,
    dataBase: new Date("2026-09-22T10:00:00.000Z"),
    notificarSecretariaFn: fakeNotificarSecretaria3d,
  });

  assert.equal(enviadasLider3d.length, 1);
  assert.match(enviadasLider3d[0].txt, /Faltam \*3 dias\*/);
  assert.doesNotMatch(enviadasLider3d[0].txt, /Formulário de Agendamento Preenchido/);
  assert.doesNotMatch(enviadasLider3d[0].txt, /https:\/\/docs\.google\.com\/document\/d\/luau-doc-123\/edit/);
  assert.equal(avisosSecretaria3d.length, 1);
  assert.match(avisosSecretaria3d[0], /Aviso à Secretaria - Lembrete de Evento/);
  assert.doesNotMatch(avisosSecretaria3d[0], /Formulário Anexado:/);
});

test("processarLembretesEventos: reuniões enviam cópia à secretaria, mas atendimento pastoral NUNCA envia à secretaria", async () => {
  const eventosMistos = [
    {
      id: "ev-reuniao-depto-sec",
      summary: "Reunião de Alinhamento - Rede de Homens",
      start: { dateTime: "2026-09-21T20:00:00-03:00" },
      calendarId: "agenda-reunioes",
    },
    {
      id: "ev-atendimento-confidencial-sec",
      summary: "Atendimento Pastoral - Roberto Teste",
      start: { dateTime: "2026-09-21T15:00:00-03:00" },
      calendarId: "agenda-atendimentos",
    },
  ];

  addLider({
    nome: "Pastor Silvano",
    telefone: "5511999997788",
    cargos: ["pastor"],
    departamento: "Geral",
  });

  const avisosSecretaria = [];
  const fakeClient = {
    sendMessage: async () => {},
  };
  const fakeNotificarSecretaria = async (c, txt) => {
    avisosSecretaria.push(txt);
  };

  await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => eventosMistos,
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase: new Date("2026-09-20T10:00:00.000Z"),
    notificarSecretariaFn: fakeNotificarSecretaria,
  });

  // Apenas a reunião deve gerar aviso na secretaria
  assert.ok(avisosSecretaria.length >= 1);
  assert.ok(avisosSecretaria.some((msg) => msg.includes("Reunião de Alinhamento - Rede de Homens")));
  // Atendimento pastoral nunca pode estar na secretaria
  assert.ok(!avisosSecretaria.some((msg) => msg.includes("Atendimento Pastoral") || msg.includes("Roberto Teste")));
});

test("montarMensagemAgendaQuinzenalSecretarias: unifica horários de preparação/limpeza e agrupa por dia", () => {
  const eventos = [
    {
      summary: "Conferência Águas Profundas",
      start: { dateTime: "2026-09-22T19:00:00-03:00" },
      location: "Templo Sede",
    },
    {
      summary: "[Preparação/Decoração] Conferência Águas Profundas",
      start: { dateTime: "2026-09-22T17:00:00-03:00" },
    },
    {
      summary: "[Limpeza] Conferência Águas Profundas",
      start: { dateTime: "2026-09-22T22:00:00-03:00" },
    },
  ];

  const msg = montarMensagemAgendaQuinzenalSecretarias(eventos, "2026-09-21", "2026-10-05");

  assert.match(msg, /AGENDA QUINZENAL DAS SECRETÁRIAS/);
  assert.match(msg, /21\/09\/2026\* a \*05\/10\/2026/);
  assert.match(msg, /Conferência Águas Profundas/);
  assert.match(msg, /17:00/);
  assert.match(msg, /horário para preparação e limpeza/);
  // Não deve aparecer itens avulsos repetidos
  assert.doesNotMatch(msg, /• \*\[Preparação\/Decoração\]/);
});

test("montarMensagemAgendaQuinzenalSecretarias: não inclui ensaios da Epifania (já é regra fixa)", () => {
  const eventos = [
    {
      summary: "Culto de Celebração",
      start: { dateTime: "2026-09-27T18:00:00-03:00" },
      location: "Templo Principal",
    },
    {
      summary: "Ensaio Geral da Epifania",
      start: { dateTime: "2026-09-24T20:00:00-03:00" },
      location: "Templo",
    },
    {
      summary: "Ensaio Louvor Epifania",
      start: { dateTime: "2026-09-26T16:00:00-03:00" },
    },
    {
      summary: "Ensaio de Louvor",
      departamento: "Epifania",
      start: { dateTime: "2026-09-29T20:00:00-03:00" },
    },
    {
      summary: "Reunião de Líderes",
      start: { dateTime: "2026-09-28T19:30:00-03:00" },
      location: "Sala de Reuniões",
    },
  ];

  assert.equal(ehEnsaioEpifania({ summary: "Ensaio Geral da Epifania" }), true);
  assert.equal(ehEnsaioEpifania({ summary: "Ensaio de Louvor", departamento: "Epifania" }), true);
  assert.equal(ehEnsaioEpifania({ summary: "Culto de Domingo" }), false);

  const msg = montarMensagemAgendaQuinzenalSecretarias(eventos, "2026-09-21", "2026-10-05");

  // Deve incluir os cultos e reuniões normais
  assert.match(msg, /Culto de Celebração/);
  assert.match(msg, /Reunião de Líderes/);

  // NÃO deve incluir ensaios do ministério Epifania
  assert.doesNotMatch(msg, /Ensaio Geral da Epifania/);
  assert.doesNotMatch(msg, /Ensaio Louvor Epifania/);
  assert.doesNotMatch(msg, /Ensaio de Louvor/);
});

test("processarEnvioAgendaSecretarias: envia na segunda-feira para Isabelly e Gabriela e previne reenvio", async () => {
  addLider({
    nome: "Isabelly Lacerda",
    telefone: "5511988880001",
    cargos: ["secretaria", "lider"],
    departamento: "Secretaria",
  });
  addLider({
    nome: "Gabriela Diniz",
    telefone: "5511988880002",
    cargos: ["secretaria", "lider"],
    departamento: "Secretaria",
  });

  const eventosMock = [
    {
      summary: "Culto de Domingo",
      start: { dateTime: "2026-09-27T18:00:00-03:00" },
      location: "Templo",
    },
  ];

  const mensagensEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensEnviadas.push({ to, txt });
    },
  };

  const fakeFetchNaoEnviado = async () => ({
    ok: true,
    text: async () => JSON.stringify({ enviado: false }),
    json: async () => ({ enviado: false }),
  });

  // 1. Em dia que NÃO é segunda-feira (ex: domingo 2026-09-20), não deve enviar
  const resDomingo = await processarEnvioAgendaSecretarias({
    client: fakeClient,
    buscarEventos: async () => eventosMock,
    dataBase: new Date("2026-09-20T10:00:00.000Z"), // Domingo
    fetchFn: fakeFetchNaoEnviado,
  });
  assert.equal(resDomingo.pulado, true);
  assert.equal(mensagensEnviadas.length, 0);

  // 2. Em uma segunda-feira (2026-09-21), deve enviar para Isabelly e Gabriela
  const resSegunda = await processarEnvioAgendaSecretarias({
    client: fakeClient,
    buscarEventos: async () => eventosMock,
    dataBase: new Date("2026-09-21T10:00:00.000Z"), // Segunda-feira
    fetchFn: fakeFetchNaoEnviado,
  });
  assert.equal(resSegunda.enviados, 2);
  assert.equal(mensagensEnviadas.length, 2);
  assert.ok(mensagensEnviadas.some((m) => m.to === "5511988880001@c.us"));
  assert.ok(mensagensEnviadas.some((m) => m.to === "5511988880002@c.us"));
  assert.match(mensagensEnviadas[0].txt, /AGENDA QUINZENAL DAS SECRETÁRIAS/);
  assert.match(mensagensEnviadas[0].txt, /Culto de Domingo/);

  // 3. Reexecução no mesmo dia não deve duplicar (idempotência)
  const resSegundaNovamente = await processarEnvioAgendaSecretarias({
    client: fakeClient,
    buscarEventos: async () => eventosMock,
    dataBase: new Date("2026-09-21T14:00:00.000Z"), // Mesma segunda-feira
    fetchFn: fakeFetchNaoEnviado,
  });
  assert.equal(resSegundaNovamente.pulado, true);
  assert.equal(mensagensEnviadas.length, 2); // Não aumentou
});

test("processarEnvioAgendaSecretarias: exclui categoricamente Gabriela Henrique e envia apenas para Gabriela Diniz e Isabelly Lacerda", async () => {
  addLider({
    nome: "Gabriela Henrique",
    telefone: "5511999990099",
    cargos: ["secretaria", "lider"],
    departamentos: ["Secretaria"],
  });

  const eventosMock = [
    {
      summary: "Reunião Geral",
      start: { dateTime: "2026-09-28T19:00:00-03:00" },
      location: "Templo",
    },
  ];

  const mensagensEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      mensagensEnviadas.push({ to, txt });
    },
  };

  await processarEnvioAgendaSecretarias({
    client: fakeClient,
    buscarEventos: async () => eventosMock,
    dataBase: new Date("2026-09-28T10:00:00.000Z"), // Segunda-feira
    forcar: true,
  });

  // Sob nenhuma hipótese Gabriela Henrique deve receber
  assert.ok(!mensagensEnviadas.some((m) => m.to.includes("5511999990099")), "Gabriela Henrique NÃO pode receber a mensagem");

  // Gabriela Diniz e Isabelly Lacerda devem estar entre as destinatárias
  const temIsabelly = mensagensEnviadas.some((m) => m.to.includes("5511970498716") || m.to.includes("5511988880001"));
  const temGabrielaDiniz = mensagensEnviadas.some((m) => m.to.includes("5511942685501") || m.to.includes("5511988880002"));
  assert.ok(temIsabelly, "Isabelly Lacerda deve receber");
  assert.ok(temGabrielaDiniz, "Gabriela Diniz deve receber");

  removeLider("5511999990099");
});

test("processarLembretesEventos: evento agendado pelo bot notifica o solicitante; evento direto da agenda notifica o líder do depto", async () => {
  const TEL_PRA_FERNANDA = "5511966661111";
  const TEL_PR_MAURICIO = "5511966662222";

  try {
    removeLider(TEL_PRA_FERNANDA);
    removeLider(TEL_PR_MAURICIO);
  } catch {}

  // Cadastra Pra Fernanda como líder de Intercessão
  addLider({
    nome: "Pra. Fernanda",
    telefone: TEL_PRA_FERNANDA,
    cargos: ["pastor", "lider"],
    departamentos: ["Intercessão"],
  });

  // Cadastra Pr Maurício
  addLider({
    nome: "Pr. Maurício",
    telefone: TEL_PR_MAURICIO,
    cargos: ["pastor", "lider"],
    departamentos: ["Pastoral"],
  });

  // Cenário 1: Evento agendado pelo bot (Pr Maurício marcou na Intercessão)
  const eventoViaBot = {
    id: "ev-bot-intercessao-unique",
    summary: "Vigília Especial da Intercessão",
    description: `Agendado via Bot - Solicitado pela Rede: Intercessão\n👤 Solicitante: Pr. Maurício\n📞 Telefone: ${TEL_PR_MAURICIO}`,
    start: { dateTime: "2026-09-25T22:00:00-03:00" },
    location: "Salão",
  };

  const enviadasBot = [];
  const fakeClientBot = {
    sendMessage: async (to, txt) => {
      enviadasBot.push({ to, txt });
    },
  };

  await processarLembretesEventos({
    client: fakeClientBot,
    buscarEventos: async () => [eventoViaBot],
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-09-20T10:00:00.000Z"),
    notificarSecretariaFn: async () => {},
  });

  // Quem marcou foi o Pr Maurício -> Somente Pr Maurício deve receber! Pra Fernanda NÃO recebe.
  assert.equal(enviadasBot.length, 1);
  assert.match(enviadasBot[0].to, new RegExp(TEL_PR_MAURICIO));
  assert.ok(!enviadasBot.some((m) => m.to.includes(TEL_PRA_FERNANDA)), "Pra Fernanda não deve ser notificada quando marcado por outra pessoa via bot");

  // Cenário 2: Evento marcado DIRETO na agenda (sem bot, sem formulário, sem 'Agendado via Bot')
  const eventoDiretoAgenda = {
    id: "ev-direto-intercessao-unique",
    summary: "Oração Matutina da Intercessão",
    description: "Criado diretamente no Google Calendar pela liderança",
    start: { dateTime: "2026-09-25T06:00:00-03:00" },
    location: "Salão",
  };

  const enviadasDireto = [];
  const fakeClientDireto = {
    sendMessage: async (to, txt) => {
      enviadasDireto.push({ to, txt });
    },
  };

  await processarLembretesEventos({
    client: fakeClientDireto,
    buscarEventos: async () => [eventoDiretoAgenda],
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-09-20T10:00:00.000Z"),
    notificarSecretariaFn: async () => {},
  });

  // Como foi marcado direto na agenda, aí sim deve notificar os líderes do departamento (incluindo Pra Fernanda)
  assert.ok(enviadasDireto.some((m) => m.to.includes(TEL_PRA_FERNANDA)), "Pra Fernanda deve ser notificada quando marcado direto na agenda");

  removeLider(TEL_PRA_FERNANDA);
  removeLider(TEL_PR_MAURICIO);
});

test("extrairDatasEvento identifica corretamente eventos de 1 dia e múltiplos dias", () => {
  // 1 dia com dateTime
  const ev1 = {
    summary: "Culto de Domingo",
    start: { dateTime: "2026-10-10T19:00:00-03:00" },
    end: { dateTime: "2026-10-10T21:00:00-03:00" },
  };
  const res1 = extrairDatasEvento(ev1);
  assert.equal(res1.ehMultiplosDias, false);
  assert.equal(res1.primeiroDia, "2026-10-10");
  assert.equal(res1.dataExibicao, "10/10/2026");

  // Vários dias consecutivos com dateTime
  const evConsecutivo = {
    summary: "Conferência de Avivamento",
    start: { dateTime: "2026-10-10T19:00:00-03:00" },
    end: { dateTime: "2026-10-12T21:00:00-03:00" },
  };
  const res2 = extrairDatasEvento(evConsecutivo);
  assert.equal(res2.ehMultiplosDias, true);
  assert.equal(res2.primeiroDia, "2026-10-10");
  assert.equal(res2.ultimoDia, "2026-10-12");
  assert.equal(res2.dataExibicao, "10/10/2026 a 12/10/2026");

  // Vários dias com date (dia inteiro no Google Calendar, data de término exclusiva)
  const evAllDay = {
    summary: "Retiro Espiritual",
    start: { date: "2026-10-10" },
    end: { date: "2026-10-13" }, // 10, 11, 12 (3 dias)
  };
  const res3 = extrairDatasEvento(evAllDay);
  assert.equal(res3.ehMultiplosDias, true);
  assert.equal(res3.primeiroDia, "2026-10-10");
  assert.equal(res3.ultimoDia, "2026-10-12");
  assert.equal(res3.dataExibicao, "10/10/2026 a 12/10/2026");
});

test("processarLembretesEventos: para eventos com mais de 1 dia o lembrete conta como o primeiro e somente esse", async () => {
  const TEL_LIDER = "5511977778888";
  addLider({
    nome: "Pastor Lucas",
    telefone: TEL_LIDER,
    cargos: ["lider", "pastor"],
    departamento: "Geral",
  });

  salvarFormularioEvento({
    evento: "Congresso de Homens",
    departamento: "Geral",
    data: "10/10/2026 a 12/10/2026",
    solicitanteId: TEL_LIDER,
    payload: {
      nomeSolicitante: "Pastor Lucas",
      tipoDuracao: "consecutivo",
    },
    docUrl: "https://docs.google.com/doc/congresso-homens",
  });

  const eventoMultiplo = {
    id: "ev-congresso-homens-multi",
    summary: "Congresso de Homens",
    start: { dateTime: "2026-10-10T19:00:00-03:00" },
    end: { dateTime: "2026-10-12T22:00:00-03:00" },
    location: "Templo Central",
  };

  // CENÁRIO 1: 5 dias antes do 1º DIA (Data base: 2026-10-05 -> alvo: 2026-10-10, o 1º dia)
  // DEVE enviar o lembrete!
  const msgsDia1 = [];
  const fakeClient1 = {
    sendMessage: async (to, txt) => {
      msgsDia1.push({ to, txt });
    },
  };

  const resDia1 = await processarLembretesEventos({
    client: fakeClient1,
    buscarEventos: async () => [eventoMultiplo],
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-10-05T10:00:00.000Z"),
    notificarSecretariaFn: async () => {},
  });

  assert.equal(resDia1.enviados, 1);
  assert.equal(msgsDia1.length, 1);
  assert.match(msgsDia1[0].txt, /Congresso de Homens/);
  assert.match(msgsDia1[0].txt, /Faltam \*5 dias\*/);
  assert.match(msgsDia1[0].txt, /10\/10\/2026 a 12\/10\/2026/);

  // CENÁRIO 2: 5 dias antes do 2º DIA (Data base: 2026-10-06 -> alvo: 2026-10-11, o 2º dia)
  // O evento com mais de 1 dia ainda estaria ativo na busca do Google, MAS NÃO DEVE ENVIAR LEMBRETE!
  const msgsDia2 = [];
  const fakeClient2 = {
    sendMessage: async (to, txt) => {
      msgsDia2.push({ to, txt });
    },
  };

  const resDia2 = await processarLembretesEventos({
    client: fakeClient2,
    buscarEventos: async () => [eventoMultiplo],
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-10-06T10:00:00.000Z"),
    notificarSecretariaFn: async () => {},
  });

  assert.equal(resDia2.enviados, 0, "Não deve enviar lembrete referente ao 2º dia de evento de vários dias");
  assert.equal(msgsDia2.length, 0);

  // CENÁRIO 3: 5 dias antes do 3º DIA (Data base: 2026-10-07 -> alvo: 2026-10-12, o 3º dia)
  // NÃO DEVE ENVIAR LEMBRETE!
  const msgsDia3 = [];
  const fakeClient3 = {
    sendMessage: async (to, txt) => {
      msgsDia3.push({ to, txt });
    },
  };

  const resDia3 = await processarLembretesEventos({
    client: fakeClient3,
    buscarEventos: async () => [eventoMultiplo],
    agendasParaLer: [],
    diasAntecedencia: 5,
    dataBase: new Date("2026-10-07T10:00:00.000Z"),
    notificarSecretariaFn: async () => {},
  });

  assert.equal(resDia3.enviados, 0, "Não deve enviar lembrete referente ao 3º dia de evento de vários dias");
  assert.equal(msgsDia3.length, 0);

  removeLider(TEL_LIDER);
});

test("processarLembretesItensADefinir: para eventos com mais de 1 dia o lembrete conta apenas pelo 1º dia", async () => {
  const TEL_LIDER = "5511966667777";
  addLider({
    nome: "Diácono Paulo",
    telefone: TEL_LIDER,
    cargos: ["lider"],
    departamento: "Louvor",
  });

  salvarFormularioEvento({
    evento: "Workshop de Louvor e Artes",
    departamento: "Louvor",
    data: "20/10/2026 a 22/10/2026",
    solicitanteId: TEL_LIDER,
    payload: {
      nomeSolicitante: "Diácono Paulo",
      tipoDuracao: "consecutivo",
      preletor: "a definir",
    },
  });

  const eventoWorkshop = {
    id: "ev-workshop-louvor-multi",
    summary: "Workshop de Louvor e Artes",
    start: { dateTime: "2026-10-20T19:00:00-03:00" },
    end: { dateTime: "2026-10-22T22:00:00-03:00" },
    location: "Auditório",
  };

  // 1. 7 dias antes do 1º DIA (Data base: 2026-10-13 -> alvo: 2026-10-20, 1º dia)
  // DEVE enviar!
  const msgs1 = [];
  const fakeClient1 = {
    sendMessage: async (to, txt) => {
      msgs1.push({ to, txt });
    },
  };

  const res1 = await processarLembretesItensADefinir({
    client: fakeClient1,
    buscarEventos: async () => [eventoWorkshop],
    diasAntecedencia: 7,
    dataBase: new Date("2026-10-13T10:00:00.000Z"),
  });

  assert.equal(res1.enviados, 1);
  assert.equal(msgs1.length, 1);
  assert.match(msgs1[0].txt, /Preletor\(a\)/);
  assert.match(msgs1[0].txt, /Faltam apenas \*7 dias\*/);

  // 2. 7 dias antes do 2º DIA (Data base: 2026-10-14 -> alvo: 2026-10-21, 2º dia)
  // NÃO DEVE enviar!
  const msgs2 = [];
  const fakeClient2 = {
    sendMessage: async (to, txt) => {
      msgs2.push({ to, txt });
    },
  };

  const res2 = await processarLembretesItensADefinir({
    client: fakeClient2,
    buscarEventos: async () => [eventoWorkshop],
    diasAntecedencia: 7,
    dataBase: new Date("2026-10-14T10:00:00.000Z"),
  });

  assert.equal(res2.enviados, 0, "Não deve enviar lembrete referente ao 2º dia");
  assert.equal(msgs2.length, 0);

  removeLider(TEL_LIDER);
});

test("obterUltimaExecucaoRotina e registrarExecucaoRotina: persiste data de rotina e evita reexecução no restart", async () => {
  const nomeRotina = "rotina_diaria_lembretes";
  const diaHoje = new Date().toISOString().slice(0, 10);

  // Antes de registrar
  const antes = obterUltimaExecucaoRotina(nomeRotina);
  
  // Registra hoje
  const ok = registrarExecucaoRotina(nomeRotina, diaHoje);
  assert.equal(ok, true);

  const depois = obterUltimaExecucaoRotina(nomeRotina);
  assert.equal(depois, diaHoje);

  // Inicia agendador e verifica que checarExecutar pula execução se já rodou hoje
  let rotinasChamadas = 0;
  const agendador = iniciarAgendadorLembretes({
    client: {
      sendMessage: async () => {
        rotinasChamadas++;
      },
    },
    buscarEventos: async () => [],
    horaExecucao: 8,
  });

  // Limpa timers para não manter o processo preso
  clearTimeout(agendador.timeoutInicial);
  clearInterval(agendador.timer);

  // Tenta chamar checarExecutar sem forçar (deve pular)
  await agendador.checarExecutar(false);
  assert.equal(rotinasChamadas, 0, "Não deve reexecutar rotina se já rodou hoje");
});

test("Treinamento / Curso: lembrete de 5 dias só é enviado para a 1ª sessão e isento de itens a definir", async () => {
  const TEL_LIDER_TR = "5511999994321";
  try { removeLider(TEL_LIDER_TR); } catch {}
  addLider({
    nome: "Líder de Intercessão",
    telefone: TEL_LIDER_TR,
    cargos: ["lider"],
    departamento: "Intercessão",
  });

  const idTr = "google-ev-treina-intercessao-01";
  try {
    db.prepare("DELETE FROM lembretes_enviados WHERE eventoId = ?").run(idTr);
  } catch {}

  const evTreinamento = {
    id: idTr,
    summary: "Treinamento de Intercessão - Módulos 1 e 2",
    description: "Curso de intercessão e prática profética.\nSolicitante: Líder de Intercessão\nTelefone: 5511999994321\nSessão 1: 2026-11-20\nSessão 2: 2026-11-27",
    start: { dateTime: "2026-11-20T19:30:00-03:00" },
    end: { dateTime: "2026-11-20T21:30:00-03:00" },
    location: "Templo",
    calendarId: "cal-intercessao"
  };

  // 1. 5 dias antes da 1ª SESSÃO (Data base: 2026-11-15 -> alvo: 2026-11-20)
  const msgs1 = [];
  const fakeClient1 = {
    sendMessage: async (to, txt) => {
      msgs1.push({ to, txt });
    },
  };

  const res1 = await processarLembretesEventos({
    client: fakeClient1,
    buscarEventos: async () => [evTreinamento],
    agendasParaLer: ["cal-intercessao"],
    diasAntecedencia: 5,
    dataBase: new Date("2026-11-15T10:00:00.000Z"),
  });

  assert.equal(res1.enviados, 1);
  assert.equal(msgs1.length, 1);
  assert.match(msgs1[0].txt, /Treinamento de Intercessão/);
  assert.match(msgs1[0].txt, /Líder de Intercessão/);

  // 2. 5 dias antes da 2ª SESSÃO (Data base: 2026-11-22 -> alvo: 2026-11-27)
  const evTreinaSessao2 = {
    ...evTreinamento,
    start: { dateTime: "2026-11-27T19:30:00-03:00" },
    end: { dateTime: "2026-11-27T21:30:00-03:00" },
  };

  const msgs2 = [];
  const fakeClient2 = {
    sendMessage: async (to, txt) => {
      msgs2.push({ to, txt });
    },
  };

  const res2 = await processarLembretesEventos({
    client: fakeClient2,
    buscarEventos: async () => [evTreinaSessao2],
    agendasParaLer: ["cal-intercessao"],
    diasAntecedencia: 5,
    dataBase: new Date("2026-11-22T10:00:00.000Z"),
  });

  assert.equal(res2.enviados, 0, "Não deve enviar lembrete de 5 dias para sessões subsequentes de treinamento");
  assert.equal(msgs2.length, 0);

  // 3. Treinamento é isento do lembrete de ficha/itens a definir (processarLembretesItensADefinir)
  const msgsItens = [];
  const fakeClientItens = {
    sendMessage: async (to, txt) => {
      msgsItens.push({ to, txt });
    },
  };

  const resItens = await processarLembretesItensADefinir({
    client: fakeClientItens,
    buscarEventos: async () => [evTreinamento],
    diasAntecedencia: 7,
    dataBase: new Date("2026-11-13T10:00:00.000Z"),
  });

  assert.equal(resItens.enviados, 0, "Treinamento não deve receber cobrança de itens a definir");

  try { removeLider(TEL_LIDER_TR); } catch {}
});

test("Reuniões: não envia lembrete duplicado mesmo quando o evento consta em múltiplas agendas", async () => {
  const TEL_LIDER_REUNIAO = "5511988889999";
  addLider({
    nome: "Líder Reunião Teste",
    telefone: TEL_LIDER_REUNIAO,
    cargos: ["lider"],
    departamento: "Rede de Homens",
  });

  // Simula o mesmo evento de reunião cadastrado na agenda de Reuniões e duplicado na de Uso do Salão
  const reuniaoAgendaOficial = {
    id: "ev-reuniao-oficial-1",
    summary: "Reunião de Líderes - Rede de Homens",
    description: `Agendado via Bot - Departamento: Rede de Homens\nSolicitante: Líder Reunião Teste\nTelefone: ${TEL_LIDER_REUNIAO}`,
    start: { dateTime: "2026-11-20T20:00:00-03:00" },
    end: { dateTime: "2026-11-20T21:30:00-03:00" },
    calendarId: "b8f01bfd149139d388080ec63176c2556e6e1aedce184b84d37671c3d082d238@group.calendar.google.com",
  };

  const reuniaoAgendaSalao = {
    id: "ev-reuniao-salao-copia-2",
    summary: "Reunião de Líderes - Rede de Homens",
    description: `Uso do Salão para Reunião\nTelefone: ${TEL_LIDER_REUNIAO}`,
    start: { dateTime: "2026-11-20T20:00:00-03:00" },
    end: { dateTime: "2026-11-20T21:30:00-03:00" },
    calendarId: "49b999ac91607d07310d7e36a26fe088ddc3cd2b34ff741a0e139b43a18bdabc@group.calendar.google.com",
  };

  const msgsEnviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      msgsEnviadas.push({ to, txt });
    },
  };

  // Executa processarLembretesEventos com 1 dia de antecedência passando ambos os eventos
  const res = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => [reuniaoAgendaOficial, reuniaoAgendaSalao],
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase: new Date("2026-11-19T10:00:00.000Z"),
  });

  assert.equal(res.enviados, 1, "Deve enviar exatamente 1 lembrete de reunião, deduplicando entre agendas");
  assert.equal(msgsEnviadas.length, 1, "Apenas 1 mensagem de WhatsApp deve ser enviada para o líder");
  assert.ok(msgsEnviadas[0].txt.includes("Reunião de Líderes - Rede de Homens"));

  // Se a rotina rodar novamente (ex: 15 min depois), NÃO deve reenviar
  const msgsSegundaTentativa = [];
  const fakeClient2 = {
    sendMessage: async (to, txt) => {
      msgsSegundaTentativa.push({ to, txt });
    },
  };

  const res2 = await processarLembretesEventos({
    client: fakeClient2,
    buscarEventos: async () => [reuniaoAgendaOficial, reuniaoAgendaSalao],
    agendasParaLer: [],
    diasAntecedencia: 1,
    dataBase: new Date("2026-11-19T10:15:00.000Z"),
  });

  assert.equal(res2.enviados, 0, "Segunda execução no mesmo dia não deve reenviar o lembrete");
  assert.equal(msgsSegundaTentativa.length, 0, "Nenhuma mensagem deve ser enviada na repetição");

  try { removeLider(TEL_LIDER_REUNIAO); } catch {}
  db.prepare("DELETE FROM lembretes_enviados WHERE eventoId LIKE 'ev-reuniao-%'").run();
});

test("montarMensagemLembrete: usa tom direto da secretaria sem mencionar 'falar com a secretaria'", () => {
  const msg = montarMensagemLembrete({
    nomeLider: "Débora",
    evento: "Culto de Natal",
    data: "2026-12-20",
    horario: "18:00",
    diasRestantes: 5,
  });
  assert.doesNotMatch(msg, /falar com a secretaria/i);
  assert.match(msg, /responder esta mensagem/i);
});

test("processarLembretesEventos: não duplica lembretes de 3 dias e 5 dias mesmo com eventos em múltiplas agendas, IDs diferentes ou chamadas concorrentes", async () => {
  const TEL_LIDER_DEDUP = "5511988883322";
  addLider({ nome: "Líder Dedup Teste", telefone: TEL_LIDER_DEDUP, cargos: ["lider"], departamentos: ["Rede de Mulheres"] });

  const evCal1 = {
    id: "gcal-natal-cal1",
    calendarId: "agenda-mulheres",
    summary: "Culto Especial de Natal Dedup",
    description: `Responsável: Líder Dedup Teste\nTelefone: ${TEL_LIDER_DEDUP}`,
    start: { dateTime: "2026-12-20T18:00:00-03:00" },
    end: { dateTime: "2026-12-20T21:00:00-03:00" },
  };
  const evCal2 = {
    id: "gcal-natal-cal2-diferente",
    calendarId: "agenda-geral",
    summary: "Culto Especial de Natal Dedup",
    description: `Responsável: Líder Dedup Teste\nTelefone: ${TEL_LIDER_DEDUP}`,
    start: { dateTime: "2026-12-20T21:00:00.000Z" }, // mesmo instante em UTC
    end: { dateTime: "2026-12-21T00:00:00.000Z" },
  };

  const enviadas = [];
  const fakeClient = {
    sendMessage: async (to, txt) => {
      // Simula latência de rede para testar condição de corrida
      await new Promise((r) => setTimeout(r, 20));
      enviadas.push({ to, txt });
    },
  };

  // Dispara duas execuções concorrentes de 3 dias antes simultaneamente (simula reconexão / race condition)
  const [r1, r2] = await Promise.all([
    processarLembretesEventos({
      client: fakeClient,
      buscarEventos: async () => [evCal1, evCal2],
      diasAntecedencia: 3,
      dataBase: new Date("2026-12-17T10:00:00-03:00"),
      notificarSecretariaFn: null,
    }),
    processarLembretesEventos({
      client: fakeClient,
      buscarEventos: async () => [evCal1, evCal2],
      diasAntecedencia: 3,
      dataBase: new Date("2026-12-17T10:00:00-03:00"),
      notificarSecretariaFn: null,
    }),
  ]);

  assert.equal(r1.enviados + r2.enviados, 1, "Deve enviar exatamente 1 lembrete de 3 dias mesmo em chamadas concorrentes");
  assert.equal(enviadas.length, 1, "Apenas 1 mensagem deve ser entregue ao líder");

  // Chamada subsequente com um terceiro eventId diferente (simulando edição no Google Calendar) também não pode duplicar
  const evCal3 = { ...evCal1, id: "gcal-natal-cal3-editado" };
  const r3 = await processarLembretesEventos({
    client: fakeClient,
    buscarEventos: async () => [evCal3],
    diasAntecedencia: 3,
    dataBase: new Date("2026-12-17T11:00:00-03:00"),
    notificarSecretariaFn: null,
  });
  assert.equal(r3.enviados, 0, "Mesmo com eventId alterado, não pode duplicar lembrete de 3 dias");
  assert.equal(enviadas.length, 1);

  try { removeLider(TEL_LIDER_DEDUP); } catch {}
});



