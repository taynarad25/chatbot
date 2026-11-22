const db = require("../db");

// Array mantido em memória e sempre atualizado por mutação (nunca reatribuído).
// bot/chatbot.js guarda essa mesma referência ao montar o messageHandler, então
// uma alteração feita pelo painel (add/remove) já vale na próxima mensagem, sem
// precisar reiniciar o bot.
const telefonesLideres = [];

const CARGOS_LIDERANCA = [
  "lider",
  "líder",
  "pastor",
  "pastora",
  "diretor",
  "diretoria",
  "secretaria",
  "admin",
  "administrador"
];

function normalizarTelefone(telefone) {
  return String(telefone || "").replace(/\D/g, "");
}

function normalizarCargos(cargos) {
  if (!cargos) return ["membro"];
  let arr = [];
  if (Array.isArray(cargos)) {
    arr = cargos;
  } else if (typeof cargos === "string") {
    try {
      const parsed = JSON.parse(cargos);
      arr = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      arr = cargos.split(",").map((c) => c.trim());
    }
  }
  const limpos = arr
    .map((c) => String(c || "").toLowerCase().trim())
    .filter(Boolean);
  const unicos = Array.from(new Set(limpos));
  return unicos.length > 0 ? unicos : ["membro"];
}

function isLiderOuPastorValido(u) {
  if (!u) return false;
  const cargos = normalizarCargos(u.cargos);
  const role = String(u.role || "").toLowerCase().trim();
  const username = String(u.username || "").toLowerCase().trim();
  const nome = String(u.nome || "").toLowerCase().trim();
  const tel = String(u.telefone || "").replace(/\D/g, "");

  // Secretárias / Administradores oficiais
  if (
    role === "admin" ||
    username === "admin" ||
    username === "gabriela" ||
    username === "isabelly" ||
    tel === "5511942685501" ||
    tel === "5511970498716" ||
    nome.includes("gabriela diniz") ||
    nome.includes("isabelly lacerda")
  ) {
    return true;
  }

  // Se o cargo explícito for APENAS membro (ou não tiver nenhum cargo de liderança)
  const temCargoLideranca = cargos.some((c) => CARGOS_LIDERANCA.includes(c));
  if (!temCargoLideranca && !CARGOS_LIDERANCA.includes(role)) {
    return false;
  }

  if (cargos.includes("membro") && !temCargoLideranca) {
    return false;
  }

  // Pastores e Diretores têm acesso garantido
  const ehPastorOuDiretor =
    cargos.some((c) => ["pastor", "pastora", "diretor", "diretoria"].includes(c)) ||
    role === "pastor" ||
    role === "pastora" ||
    role === "diretor" ||
    role === "diretoria" ||
    nome.startsWith("pastor ") ||
    nome.startsWith("pastora ") ||
    nome.startsWith("pr ") ||
    nome.startsWith("pra ");
  if (ehPastorOuDiretor) {
    return true;
  }

  // Para líderes: deve ter um departamento/ministério real associado
  // (Membros sem ministério não são líderes ativos da igreja)
  const deptos = Array.isArray(u.departamentos) ? u.departamentos : (u.departamento ? [u.departamento] : []);
  const temDeptoReal = deptos.some((d) => {
    const dLimpo = String(d || "").trim().toLowerCase();
    return dLimpo && dLimpo !== "líder" && dLimpo !== "lider" && dLimpo !== "membro" && dLimpo !== "geral" && dLimpo !== "nenhum";
  });

  return Boolean(temCargoLideranca && temDeptoReal);
}

function sincronizarTelefones() {
  const rows = db.prepare("SELECT telefone, cargos, departamento FROM lideres").all();
  telefonesLideres.length = 0;
  const apenasLideres = rows.filter((r) => {
    const cargos = normalizarCargos(r.cargos);
    return cargos.includes("lider") && !cargos.every((c) => c === "membro");
  });
  telefonesLideres.push(...apenasLideres.map((r) => r.telefone));
}

function limparMembrosSemDepartamento() {
  try {
    const rows = db.prepare("SELECT telefone, nome, cargos, departamento FROM lideres").all();
    const updateStmt = db.prepare("UPDATE lideres SET cargos = ? WHERE telefone = ?");
    for (const r of rows) {
      const nomeLower = String(r.nome || "").toLowerCase().trim();
      const ehEspecial = nomeLower.includes("diniz") || nomeLower.includes("isabelly") || nomeLower.startsWith("pastor") || nomeLower.startsWith("pastora") || nomeLower.startsWith("pr ") || nomeLower.startsWith("pra ");
      if (ehEspecial) continue;

      const deptos = normalizarDepartamentos(r.departamento);
      const temDeptoReal = deptos.some((d) => {
        const dl = d.toLowerCase();
        return dl && dl !== "líder" && dl !== "lider" && dl !== "membro" && dl !== "geral" && dl !== "nenhum";
      });

      if (!temDeptoReal) {
        const cargosAtuais = normalizarCargos(r.cargos);
        const ehPastorOuDiretor = cargosAtuais.some((c) => ["pastor", "pastora", "diretor", "diretoria"].includes(c));
        if (!ehPastorOuDiretor) {
          if (!cargosAtuais.includes("membro") || cargosAtuais.includes("lider")) {
            updateStmt.run(JSON.stringify(["membro"]), r.telefone);
          }
        }
      }
    }
  } catch (err) {
    console.warn("[Lideres] Aviso ao verificar membros na base de líderes:", err.message);
  }
}

// Na primeira execução (banco ainda sem nenhum líder), semeia a partir da
// variável de ambiente WHATSAPP_LIDERES para não perder os números já
// configurados. A partir daí, o banco passa a ser a fonte de verdade.
function seedFromEnvSeNecessario() {
  const { total } = db.prepare("SELECT COUNT(*) AS total FROM lideres").get();
  if (total > 0) return;

  const numeros = (process.env.WHATSAPP_LIDERES || "")
    .split(",")
    .map(normalizarTelefone)
    .filter(Boolean);
  if (numeros.length === 0) return;

  const agora = new Date().toISOString();
  const cargosPadrao = JSON.stringify(["lider"]);
  const insert = db.prepare("INSERT INTO lideres (telefone, nome, cargos, createdAt) VALUES (?, ?, ?, ?)");
  numeros.forEach((telefone) => insert.run(telefone, "", cargosPadrao, agora));
  console.log(`[Lideres] Banco semeado a partir de WHATSAPP_LIDERES com ${numeros.length} número(s).`);
}

function normalizarDepartamentos(deptos) {
  if (!deptos) return [];
  let arr = [];
  if (Array.isArray(deptos)) {
    arr = deptos;
  } else if (typeof deptos === "string") {
    try {
      const parsed = JSON.parse(deptos);
      arr = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      arr = deptos.split(",").map((d) => d.trim());
    }
  }
  const limpos = arr
    .map((d) => String(d || "").trim())
    .filter(Boolean);
  return Array.from(new Set(limpos));
}

function normalizarDataNascimento(dataStr) {
  if (!dataStr) return "";
  const limpo = String(dataStr).trim();
  if (!limpo) return "";

  // Formato AAAA-MM-DD
  const matchIso = limpo.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (matchIso) {
    const [, a, m, d] = matchIso;
    const diaNum = parseInt(d, 10);
    const mesNum = parseInt(m, 10);
    if (diaNum >= 1 && diaNum <= 31 && mesNum >= 1 && mesNum <= 12) {
      return `${String(diaNum).padStart(2, "0")}/${String(mesNum).padStart(2, "0")}/${a}`;
    }
    return "";
  }

  // Formato DD/MM/AAAA ou DD/MM
  const matchBr = limpo.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/](\d{2,4}))?$/);
  if (matchBr) {
    const [, d, m, a] = matchBr;
    const diaNum = parseInt(d, 10);
    const mesNum = parseInt(m, 10);
    if (diaNum >= 1 && diaNum <= 31 && mesNum >= 1 && mesNum <= 12) {
      const dia = String(diaNum).padStart(2, "0");
      const mes = String(mesNum).padStart(2, "0");
      if (a) {
        const ano = a.length === 2 ? `20${a}` : a;
        return `${dia}/${mes}/${ano}`;
      }
      return `${dia}/${mes}`;
    }
    return "";
  }

  return "";
}

function loadLideres() {
  try {
    seedFromEnvSeNecessario();
    limparMembrosSemDepartamento();
    const rows = db.prepare("SELECT * FROM lideres").all();
    const lideres = {};
    for (const row of rows) {
      const cargos = normalizarCargos(row.cargos);
      const departamentos = normalizarDepartamentos(row.departamento);
      lideres[row.telefone] = {
        nome: row.nome,
        telefone: row.telefone,
        cargos,
        departamentos,
        departamento: departamentos.join(", "),
        dataNascimento: row.dataNascimento || "",
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    }

    console.log(`[Lideres] Banco carregado. ${Object.keys(lideres).length} usuário(s)/líder(es) detectado(s).`);
    sincronizarTelefones();
    return lideres;
  } catch (err) {
    console.error("[ALERTA:persistencia] Erro crítico ao carregar líderes. Retornando vazio para evitar perda de dados.", err);
    sincronizarTelefones();
    return {};
  }
}

function listLideres() {
  const lideres = loadLideres();
  return Object.values(lideres).sort((a, b) => a.nome.localeCompare(b.nome));
}

function obterUsuarioPorTelefone(telefone) {
  const telefoneNormalizado = normalizarTelefone(telefone);
  const lideres = loadLideres();
  if (lideres[telefoneNormalizado]) {
    return lideres[telefoneNormalizado];
  }
  return {
    nome: "",
    telefone: telefoneNormalizado,
    cargos: [],
    departamentos: [],
    departamento: "",
    dataNascimento: "",
  };
}

function addLider({ nome, telefone, cargos, departamentos, departamento, dataNascimento }) {
  const telefoneNormalizado = normalizarTelefone(telefone);
  if (!telefoneNormalizado) return { ok: false, message: "Telefone inválido." };
  if (!nome || !nome.trim()) return { ok: false, message: "Nome é obrigatório." };

  const existente = db.prepare("SELECT telefone FROM lideres WHERE telefone = ?").get(telefoneNormalizado);
  if (existente) return { ok: false, message: "Já existe um usuário com esse telefone." };

  const cargosNormalizados = normalizarCargos(cargos);
  const deptosNormalizados = normalizarDepartamentos(departamentos !== undefined ? departamentos : departamento);
  const dataNascimentoNormalizada = normalizarDataNascimento(dataNascimento);

  db.prepare("INSERT INTO lideres (telefone, nome, cargos, departamento, dataNascimento, createdAt) VALUES (?, ?, ?, ?, ?, ?)")
    .run(telefoneNormalizado, nome.trim(), JSON.stringify(cargosNormalizados), JSON.stringify(deptosNormalizados), dataNascimentoNormalizada, new Date().toISOString());
  sincronizarTelefones();
  console.log(`[Lideres] Usuário adicionado: ${nome.trim()} (${telefoneNormalizado}) - Cargos: [${cargosNormalizados.join(", ")}] - Deptos: [${deptosNormalizados.join(", ") || "Nenhum"}] - Nasc: ${dataNascimentoNormalizada || "N/A"}`);
  return { ok: true, message: "Usuário adicionado com sucesso." };
}

function updateLider(telefoneAtual, { nome, telefone, cargos, departamentos, departamento, dataNascimento }) {
  const telefoneAtualNormalizado = normalizarTelefone(telefoneAtual);
  const novoTelefoneNormalizado = normalizarTelefone(telefone);
  if (!novoTelefoneNormalizado) return { ok: false, message: "Telefone inválido." };
  if (!nome || !nome.trim()) return { ok: false, message: "Nome é obrigatório." };

  const liderExistente = db.prepare("SELECT * FROM lideres WHERE telefone = ?").get(telefoneAtualNormalizado);
  if (!liderExistente) return { ok: false, message: "Líder não encontrado." };

  if (novoTelefoneNormalizado !== telefoneAtualNormalizado) {
    const conflito = db.prepare("SELECT telefone FROM lideres WHERE telefone = ?").get(novoTelefoneNormalizado);
    if (conflito) return { ok: false, message: "Já existe um usuário com esse telefone." };
  }

  const cargosNormalizados = normalizarCargos(cargos !== undefined ? cargos : liderExistente.cargos);
  const deptosFonte = departamentos !== undefined ? departamentos : (departamento !== undefined ? departamento : liderExistente.departamento);
  const deptosNormalizados = normalizarDepartamentos(deptosFonte);
  const dataNascFonte = dataNascimento !== undefined ? normalizarDataNascimento(dataNascimento) : (liderExistente.dataNascimento || "");

  db.prepare("DELETE FROM lideres WHERE telefone = ?").run(telefoneAtualNormalizado);
  db.prepare("INSERT INTO lideres (telefone, nome, cargos, departamento, dataNascimento, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(novoTelefoneNormalizado, nome.trim(), JSON.stringify(cargosNormalizados), JSON.stringify(deptosNormalizados), dataNascFonte, liderExistente.createdAt, new Date().toISOString());
  sincronizarTelefones();
  console.log(`[Lideres] Usuário editado: ${telefoneAtualNormalizado} -> ${nome.trim()} (${novoTelefoneNormalizado}) - Cargos: [${cargosNormalizados.join(", ")}] - Deptos: [${deptosNormalizados.join(", ") || "Nenhum"}] - Nasc: ${dataNascFonte || "N/A"}`);
  return { ok: true, message: "Usuário atualizado com sucesso." };
}

function removeLider(telefone) {
  const telefoneNormalizado = normalizarTelefone(telefone);
  const existente = db.prepare("SELECT telefone FROM lideres WHERE telefone = ?").get(telefoneNormalizado);
  if (!existente) return { ok: false, message: "Líder não encontrado." };

  db.prepare("DELETE FROM lideres WHERE telefone = ?").run(telefoneNormalizado);
  sincronizarTelefones();
  console.log(`[Lideres] Usuário removido: ${telefoneNormalizado}`);
  return { ok: true, message: "Usuário removido com sucesso." };
}

function obterLideresPorDepartamento(departamento) {
  if (!departamento || !String(departamento).trim()) return [];
  const deptoNorm = String(departamento).trim().toLowerCase();
  const todos = listLideres();
  return todos.filter((l) => {
    const deptos = Array.isArray(l.departamentos) ? l.departamentos : normalizarDepartamentos(l.departamento);
    return deptos.some((d) => {
      const dNorm = String(d || "").trim().toLowerCase();
      if (!dNorm) return false;
      return dNorm === deptoNorm || dNorm.includes(deptoNorm) || deptoNorm.includes(dNorm);
    });
  });
}

module.exports = {
  telefonesLideres,
  loadLideres,
  listLideres,
  addLider,
  updateLider,
  removeLider,
  normalizarCargos,
  normalizarDepartamentos,
  normalizarDataNascimento,
  obterUsuarioPorTelefone,
  obterLideresPorDepartamento,
  isLiderOuPastorValido,
  CARGOS_LIDERANCA,
};
