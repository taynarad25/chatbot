process.env.TZ = "America/Sao_Paulo";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const gestao = require("../web/gestao");
const { addLider } = require("../web/lideres");
const db = require("../db");
const { montarResourceEvento } = require("../bot/agendamentoAutomatico");

test("Responsável pelo Evento - Painel Web: dropdown de responsáveis em todos os formulários", async () => {
  // Cadastra líderes e membros de teste
  try {
    addLider({ nome: "Pastor André Teste", telefone: "5511999991111", cargos: ["pastor"], departamentos: ["Pastoral"] });
    addLider({ nome: "Líder Débora Teste", telefone: "5511999992222", cargos: ["lider"], departamentos: ["Rede de Mulheres"] });
    addLider({ nome: "Membro David Teste", telefone: "5511999993333", cargos: ["membro"] });
    addLider({ nome: "Membro Ana Teste", telefone: "5511999994444", cargos: [] });
  } catch (_) {}

  const sessionSecretaria = {
    username: "gabriela",
    nome: "Gabriela Diniz",
    role: "admin",
    telefone: "5511942685501"
  };

  const html = gestao.renderGestaoHtml({ user: sessionSecretaria });

  // Verifica se todos os campos de responsável existem
  assert.ok(html.includes('id="ev_responsavel"'), "Formulário de Evento deve ter select id='ev_responsavel'");
  assert.ok(html.includes('id="reu_responsavel"'), "Formulário de Reunião deve ter select id='reu_responsavel'");
  assert.ok(html.includes('id="ens_responsavel"'), "Formulário de Ensaio deve ter select id='ens_responsavel'");
  assert.ok(html.includes('id="culto_responsavel"'), "Formulário de Culto Temático deve ter select id='culto_responsavel'");
  assert.ok(html.includes('id="treina_responsavel"'), "Formulário de Treinamento deve ter select id='treina_responsavel'");
  assert.ok(html.includes('id="acao_responsavel"'), "Formulário de Ação deve ter select id='acao_responsavel'");

  // Verifica se os líderes cadastrados aparecem nas opções
  assert.ok(html.includes("Pastor André Teste"), "Deve listar Pastor André nas opções de responsável");
  assert.ok(html.includes("5511999991111"), "Deve conter telefone do Pastor André nas opções");
  assert.ok(html.includes("Líder Débora Teste"), "Deve listar Líder Débora nas opções de responsável");

  // Rigoroso: Membros JAMAIS podem aparecer na lista de responsáveis
  assert.ok(!html.includes("Membro David Teste"), "Membro não pode constar na lista de responsáveis");
  assert.ok(!html.includes("Membro Ana Teste"), "Membro sem departamento não pode constar na lista de responsáveis");
  assert.ok(!html.includes("5511999993333"), "Telefone de membro não pode constar nas opções");
  assert.ok(!html.includes("5511999994444"), "Telefone de membro não pode constar nas opções");
  assert.ok(!html.includes("(Líder)"), "Não deve haver fallback fictício (Líder) para membros sem departamento");

  // Membro comum não tem permissão de acesso ao site de gestão
  const perfilMembro = gestao.obterPerfilGestao({ username: "membro.teste", telefone: "5511999993333" });
  assert.equal(perfilMembro.isLider, false, "Membro deve ter isLider = false");
  assert.equal(perfilMembro.nivelAcesso, 0, "Membro deve ter nivelAcesso = 0");
  assert.equal(perfilMembro.role, "membro", "Perfil deve constar como membro");
});

test("Responsável pelo Evento - Painel Web: criarSolicitacaoEventoWeb grava responsável e cadastradoPor", async () => {
  const sessionSecretaria = {
    username: "gabriela",
    nome: "Gabriela Diniz",
    role: "admin",
    telefone: "5511942685501"
  };

  let avisoEnviado = "";
  const mockClient = {
    async sendMessage(to, text) {
      avisoEnviado = text;
      return { id: "msg_123" };
    }
  };

  const payload = {
    tipo: "evento",
    nome_evento: "Congresso de Mulheres 2026",
    departamento: "Rede de Mulheres",
    tipo_duracao: "unico",
    data: "19/12/2026",
    horario_inicio: "19:00",
    horario_termino: "21:30",
    local: "Comunidade Cristã Curados",
    publico: "Mulheres",
    responsavel_nome: "Líder Débora Teste",
    responsavel_telefone: "5511999992222",
    precisa_inscricao: "nao",
    precisa_valor_ministerio: "nao"
  };

  const res = await gestao.criarSolicitacaoEventoWeb(payload, sessionSecretaria, () => mockClient);
  assert.ok(res.ok);
  assert.ok(res.codigo);

  // Verifica no pendente se o solicitanteId gravado é o telefone do responsável
  const { buscarPendente } = require("../bot/pendentesAprovacao");
  const pendente = buscarPendente(res.codigo);
  assert.ok(pendente);
  assert.equal(pendente.solicitanteId, "5511999992222", "solicitanteId deve ser o telefone do responsável escolhido");
  assert.equal(pendente.solicitanteNome, "Líder Débora Teste", "solicitanteNome deve ser o nome do responsável escolhido");
  assert.equal(pendente.responsavelTelefone, "5511999992222");
  assert.equal(pendente.cadastradoPor, "Gabriela Diniz", "cadastradoPor deve registrar a secretária");

  // Verifica no formulário inicial salvo
  const { obterFormularioEvento } = require("../bot/formularioEvento");
  const form = obterFormularioEvento("Congresso de Mulheres 2026");
  assert.ok(form);
  assert.equal(form.solicitanteId, "5511999992222", "Formulário de evento deve associar o solicitanteId ao responsável");
  assert.equal(form.payload.responsavel_nome, "Líder Débora Teste");
  assert.equal(form.payload.cadastradoPor, "Gabriela Diniz");

  // Reunião cadastrada por secretária com responsável
  const resReu = await gestao.criarSolicitacaoEventoWeb({
    tipo: "reuniao",
    departamento: "Rede de Mulheres",
    data: "22/12/2026",
    horario_inicio: "19:30",
    horario_termino: "21:00",
    local: "Na Igreja",
    pauta: "Planejamento 2027",
    responsavel_nome: "Líder Débora Teste",
    responsavel_telefone: "5511999992222"
  }, sessionSecretaria, () => mockClient);

  assert.ok(resReu.ok);
  const pendenteReu = buscarPendente(resReu.codigo);
  assert.equal(pendenteReu.solicitanteId, "5511999992222");
  assert.equal(pendenteReu.solicitanteNome, "Líder Débora Teste");
  assert.equal(pendenteReu.cadastradoPor, "Gabriela Diniz");
});

test("Google Calendar - montarResourceEvento inclui dados do responsável e autor", () => {
  const dados = {
    evento: "Retiro de Jovens Ruach",
    rede: "Rede Ruach",
    local: "Sítio Vale da Bênção",
    dia: 15,
    mes: 11,
    horarioInicio: "19:00",
    horarioFim: "22:00",
    responsavelNome: "Líder Pedro",
    responsavelTelefone: "5511988887777",
    cadastradoPor: "Gabriela Diniz"
  };

  const res = montarResourceEvento(dados, 2026);
  assert.match(res.description, /Responsável: Líder Pedro/);
  assert.match(res.description, /Telefone: 5511988887777/);
  assert.match(res.description, /Cadastrado por: Gabriela Diniz \(Secretaria\)/);
});

test("Cancelamento de Evento: salva calendarId/eventId e tolera ausência sem crash", async () => {
  const sessionSecretaria = {
    username: "gabriela",
    nome: "Gabriela Diniz",
    role: "admin",
    telefone: "5511942685501"
  };

  const { salvarPendente, buscarPendente, removerPendente } = require("../bot/pendentesAprovacao");
  const { createMessageHandler } = require("../bot/messageHandler");

  // 1. solicitarCancelamentoEventoWeb salva calendarId e eventId no pendente
  const resWeb = await gestao.criarSolicitacaoEventoWeb({
    tipo: "cancelar",
    nome_evento: "Culto de Jovens Ruach",
    calendarId: "agenda_ruach_123",
    eventId: "gcal_ev_456",
    motivo: "Mudança de planos",
    data: "28/11/2026"
  }, sessionSecretaria, () => null);

  assert.ok(resWeb.ok);
  const pendenteWeb = buscarPendente(resWeb.codigo);
  assert.ok(pendenteWeb);
  assert.equal(pendenteWeb.calendarId, "agenda_ruach_123");
  assert.equal(pendenteWeb.eventId, "gcal_ev_456");

  // 2. Simula pendente antigo sem calendarId e eventId (como ocorrido em produção)
  const codSemId = salvarPendente({
    tipo: "cancelar",
    evento: "Evento Sem Ids Teste",
    motivo: "Teste cancelamento sem id",
    solicitanteId: "5511999992222"
  });

  let respostaBot = "";
  const mockMsg = {
    from: "1203630283838@g.us", // Mensagens Secretaria
    body: "cancelar evento",
    hasQuotedMsg: true,
    async getChat() {
      return {
        isGroup: true,
        name: "Mensagens Secretaria",
        id: { _serialized: "1203630283838@g.us" }
      };
    },
    async getQuotedMessage() {
      return {
        body: `🗑️ *PEDIDO DE CANCELAMENTO*\nCódigo: ${codSemId}`,
        fromMe: true
      };
    },
    async reply(texto) {
      respostaBot = texto;
      return { id: "msg_ok" };
    }
  };

  const handler = createMessageHandler({
    client: {
      async sendMessage() { return { id: "msg_feedback" }; },
      async getChats() { return [{ name: "Mensagens Secretaria", id: { _serialized: "1203630283838@g.us" } }]; }
    },
    calendar: {
      events: {
        async delete() { return {}; }
      }
    },
    buscarEventos: async () => [],
    lideres: []
  });

  await handler(mockMsg);

  // Não deve lançar erro e deve concluir o cancelamento
  assert.ok(respostaBot.includes("Evento cancelado na agenda") || respostaBot.includes("líder notificado"));
  assert.equal(buscarPendente(codSemId), null, "Pendente deve ser removido com sucesso após cancelamento");
});
