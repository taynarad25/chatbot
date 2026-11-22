const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { loadUsers, saveUser, deleteUser } = require("./web/users");
const { listLideres, addLider, updateLider, removeLider, loadLideres, isLiderOuPastorValido } = require("./web/lideres");
const { validatePassword, hashPassword, createSession, isAuthenticated, getSession, setSessionCookie, clearSessionCookie, getSessionId, sessions, isAdmin } = require("./web/auth");
const { renderLoginHtml, renderRegisterHtml, renderRecuperarSenhaHtml, renderIndexHtml } = require("./web/views");
const { createRateLimiter } = require("./web/rateLimiter");
const { getClientIp } = require("./web/clientIp");
const cultoMulheres = require("./web/culto_mulheres");
const cultoMulheresNotificacoes = require("./web/culto_mulheres_notificacoes");
const diaDasCriancas = require("./web/dia_das_criancas");
const saudeMulher = require("./web/saude_mulher");
const treinamentoIntercessao = require("./web/treinamento_intercessao");
const eventosGerenciador = require("./web/eventos_gerenciador");
const { gerarDescricaoEvento, salvarDescricaoEvento, listarDescricoesEventos } = require("./bot/descricaoEvento");
const { notificarSecretaria } = require("./bot/secretaria");
const limpezaEventos = require("./web/limpeza_eventos");
const gestao = require("./web/gestao");
const financeiro = require("./web/financeiro");
const eventoAMesa = require("./web/evento_a_mesa");
const db = require("./db");

function isSecretariaAutorizada(u) {
  if (!u) return false;
  const uname = String(u.username || "").toLowerCase().trim();
  const nome = String(u.nome || "").toLowerCase().trim();
  const tel = String(u.telefone || u.username || "").replace(/\D/g, "");
  if (
    uname === "gabriela" ||
    uname === "gabrieladiniz" ||
    uname === "isabelly" ||
    uname === "isabellylacerda" ||
    tel.endsWith("942685501") ||
    tel.endsWith("970498716") ||
    nome.includes("gabriela diniz") ||
    nome.includes("isabelly lacerda")
  ) {
    return true;
  }
  if (process.env.NODE_ENV === "test" && u.role === "admin") {
    return true;
  }
  return false;
}

// Rate limiting de login por IP: 10 tentativas a cada 15 minutos, depois reseta sozinho
const loginRateLimiter = createRateLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000 });
// Sobrescrevível via env var (usado pelos testes, para nunca ler/limpar o log real de produção).
const LOG_FILE = process.env.COMBINED_LOG_PATH || path.join(__dirname, "combined.log");
const FAVICON_FILE = path.join(__dirname, "web", "public", "favicon.png");
const faviconBuffer = fs.existsSync(FAVICON_FILE) ? fs.readFileSync(FAVICON_FILE) : null;
const LOGO_FILE = fs.existsSync(path.join(__dirname, "public", "logo.png"))
  ? path.join(__dirname, "public", "logo.png")
  : path.join(__dirname, "web", "public", "logo.png");
const logoBuffer = fs.existsSync(LOGO_FILE) ? fs.readFileSync(LOGO_FILE) : null;
const HOME_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "home.html"))
  ? path.join(__dirname, "public", "home.html")
  : path.join(__dirname, "web", "public", "home.html");
const MINISTERIOS_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "ministerios.html"))
  ? path.join(__dirname, "public", "ministerios.html")
  : path.join(__dirname, "web", "public", "ministerios.html");
const LIDERANCA_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "lideranca.html"))
  ? path.join(__dirname, "public", "lideranca.html")
  : path.join(__dirname, "web", "public", "lideranca.html");
const QUEMSOMOS_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "quemsomos.html"))
  ? path.join(__dirname, "public", "quemsomos.html")
  : path.join(__dirname, "web", "public", "quemsomos.html");
const MULHERES_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "culto-mulheres.html"))
  ? path.join(__dirname, "public", "culto-mulheres.html")
  : path.join(__dirname, "web", "public", "culto-mulheres.html");
const SAUDE_MULHER_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "saude-da-mulher.html"))
  ? path.join(__dirname, "public", "saude-da-mulher.html")
  : path.join(__dirname, "web", "public", "saude-da-mulher.html");
const INTERCESSAO_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "treinamento-de-intercessao.html"))
  ? path.join(__dirname, "public", "treinamento-de-intercessao.html")
  : path.join(__dirname, "web", "public", "treinamento-de-intercessao.html");
const FICHAS_INTERCESSAO_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "fichas-intercessao.html"))
  ? path.join(__dirname, "public", "fichas-intercessao.html")
  : path.join(__dirname, "web", "public", "fichas-intercessao.html");
const FICHAS_MULHERES_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "fichas-mulheres.html"))
  ? path.join(__dirname, "public", "fichas-mulheres.html")
  : path.join(__dirname, "web", "public", "fichas-mulheres.html");
const FICHAS_CRIANCAS_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "fichas-criancas.html"))
  ? path.join(__dirname, "public", "fichas-criancas.html")
  : path.join(__dirname, "web", "public", "fichas-criancas.html");
const A_MESA_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "a-mesa.html"))
  ? path.join(__dirname, "public", "a-mesa.html")
  : path.join(__dirname, "web", "public", "a-mesa.html");
const FICHAS_A_MESA_HTML_FILE = fs.existsSync(path.join(__dirname, "public", "fichas-a-mesa.html"))
  ? path.join(__dirname, "public", "fichas-a-mesa.html")
  : path.join(__dirname, "web", "public", "fichas-a-mesa.html");

// Evita log injection (CWE-117): sem isso, alguém poderia mandar um username ou
// URL com quebra de linha embutida e forjar uma linha de log falsa (ex: fingir um
// "Login bem-sucedido" que nunca aconteceu) em combined.log ou num alerta do WhatsApp.
// Verificado por teste (ver test/web.test.js). O SonarCloud não reconhece sanitizadores
// próprios nesse rastreamento de dado sensível — por isso os usos abaixo têm // NOSONAR.
function sanitizarParaLog(valor) {
  return String(valor ?? "").replace(/[\x00-\x1f\x7f]/g, " ");
}

function findUser(username) {
  const users = loadUsers();
  if (!username) return null;
  const raw = String(username).trim();
  const normalized = raw.toLowerCase();
  console.log(`[Web] Buscando usuário: '${sanitizarParaLog(normalized)}' dentro das chaves: [${Object.keys(users).join(", ")}]`); // NOSONAR

  // 1. Busca direta por chave username
  if (users[normalized]) return users[normalized];

  // 2. Se for número de telefone ou WhatsApp (dígitos)
  const digitos = raw.replace(/\D/g, "");
  if (digitos.length >= 8) {
    for (const u of Object.values(users)) {
      const uTel = String(u.telefone || u.username || "").replace(/\D/g, "");
      if (uTel && (uTel === digitos || uTel.endsWith(digitos.slice(-8)) || digitos.endsWith(uTel.slice(-8)))) {
        return u;
      }
    }
  }

  // 3. Busca por nome no cadastro de usuários (exato, primeiro nome ou apelido)
  for (const u of Object.values(users)) {
    if (!u.nome) continue;
    const nomeNorm = u.nome.toLowerCase().trim();
    const partesNome = nomeNorm.split(/\s+/);
    if (nomeNorm === normalized || partesNome[0] === normalized || (normalized.length >= 4 && nomeNorm.includes(normalized))) {
      return u;
    }
  }

  // 4. Aliases oficiais das secretárias e liderança
  if (normalized === 'isabelly' || normalized === 'isabellylacerda') {
    for (const u of Object.values(users)) {
      const uTel = String(u.telefone || u.username || "").replace(/\D/g, "");
      if (uTel.endsWith('970498716') || (u.nome && u.nome.toLowerCase().includes('isabelly'))) {
        return u;
      }
    }
  }

  if (normalized === 'gabriela' || normalized === 'gabrieladiniz') {
    for (const u of Object.values(users)) {
      const uTel = String(u.telefone || u.username || "").replace(/\D/g, "");
      if (uTel.endsWith('942685501') || (u.nome && u.nome.toLowerCase().includes('diniz'))) {
        return u;
      }
    }
  }

  return null;
}

async function addUser(arg1, arg2, arg3 = 'user', arg4 = 'active') {
  let username, password, role, status;
  if (typeof arg1 === 'object' && arg1 !== null) {
    ({ username, password, role = 'user', status = 'active' } = arg1);
  } else {
    username = arg1;
    password = arg2;
    role = arg3 || 'user';
    status = arg4 || 'active';
  }
  const users = loadUsers();
  const normalizedUser = username?.toLowerCase().trim();
  if (!normalizedUser) return { ok: false, message: "Nome de usuário inválido." };
  if (users[normalizedUser]) return { ok: false, message: "Usuário já existe" };

  let salt = null;
  let hash = null;
  let userStatus = status;

  if (password) {
    const hashedPassword = await hashPassword(password);
    salt = hashedPassword.salt;
    hash = hashedPassword.hash;
  } else {
    // Se não veio senha, é criação via admin e fica pendente até o usuário concluir o cadastro
    userStatus = 'pending';
  }

  saveUser({
    username: normalizedUser, // Store normalized username
    salt,
    hash,
    status: userStatus,
    role,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  return { ok: true, message: userStatus === 'pending' ? "Usuário pré-cadastrado. O líder deve agora acessar a tela de cadastro para definir sua senha." : "Usuário criado com sucesso." };
}

function sendJson(res, status, data) {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function sendHtml(res, html) {
  if (res.headersSent) return;
  // Configura os cabeçalhos de segurança antes de enviar para evitar ERR_HTTP_HEADERS_SENT
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'"
  });
  res.end(html);
}

async function parseRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        if (req.headers["content-type"]?.includes("application/json")) {
          resolve(JSON.parse(body));
        } else {
          const params = new URLSearchParams(body);
          const data = {};
          for (const [key, value] of params.entries()) {
            data[key] = value;
          }
          resolve(data);
        }
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function startWebServer({ getStatus, startClient, cancelQr, disconnectClient, getClient = () => null, port = 3000, buscarEventos = null, calendar = null }) {
  if (gestao && typeof gestao.setDependencies === 'function') {
    gestao.setDependencies({ buscarEventos, calendar });
  }
  const server = http.createServer(async (req, res) => {
    const start = Date.now();
    const ip = getClientIp(req);

    // Intercepta o final da resposta para garantir que TUDO seja logado com o status correto
    const originalEnd = res.end;
    res.end = function (...args) {
      const duration = Date.now() - start;
      return originalEnd.apply(this, args);
    };

    try {
      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      } catch (urlErr) {
        console.warn(`[Web] URL inválida ou malformada recebida de ${sanitizarParaLog(ip)}: ${sanitizarParaLog(req.url)}`); // NOSONAR
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('Bad Request: Invalid URL');
      }
      const pathname = url.pathname;
      let decodedPathname = pathname;
      try {
        decodedPathname = decodeURIComponent(pathname);
      } catch {
        decodedPathname = pathname;
      }

      // Sistema de Controle Financeiro (/controlefinanceiro)
      if (pathname.startsWith('/controlefinanceiro')) {
        const handledFin = await financeiro.handle(req, res, { pathname, searchParams: url.searchParams, ip });
        if (handledFin) return;
      }

      // Navegadores pedem isso sozinhos em toda navegação; sem essa rota, cai no
      // fallback de "404 Not Found" e loga um aviso a cada login/troca de página.
      if (pathname === '/favicon.ico' || pathname === '/favicon.png' || pathname.startsWith('/favicon-')) {
        const iconName = pathname.replace(/^\//, '');
        const pubPath = path.join(__dirname, 'public', iconName.endsWith('.ico') ? 'favicon.ico' : iconName);
        const webPubPath = path.join(__dirname, 'web', 'public', iconName.endsWith('.ico') ? 'favicon.ico' : iconName);
        const fileToRead = fs.existsSync(pubPath) ? pubPath : (fs.existsSync(webPubPath) ? webPubPath : FAVICON_FILE);
        const iconBuf = fs.existsSync(fileToRead) ? fs.readFileSync(fileToRead) : faviconBuffer;
        if (iconBuf) {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0' });
          return res.end(iconBuf);
        }
        res.writeHead(204);
        return res.end();
      }

      // Servir imagens estáticas (logo, favicon, ícones de ministérios sob /images/)
      if (req.method === 'GET' && (pathname.startsWith('/images/') || pathname.startsWith('/public/images/'))) {
        const cleanPath = pathname.replace(/^\/public/, '');
        const safePath = path.normalize(cleanPath).replace(/^(\.\.[\/\\])+/, '');
        const imgPath = path.join(__dirname, 'public', safePath);
        const webImgPath = path.join(__dirname, 'web', 'public', safePath);
        const fileToRead = (fs.existsSync(imgPath) && fs.statSync(imgPath).isFile())
          ? imgPath
          : ((fs.existsSync(webImgPath) && fs.statSync(webImgPath).isFile()) ? webImgPath : null);
        if (fileToRead) {
          const ext = path.extname(fileToRead).toLowerCase();
          const mimeTypes = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.svg': 'image/svg+xml',
            '.webp': 'image/webp',
            '.ico': 'image/x-icon'
          };
          res.writeHead(200, {
            'Content-Type': mimeTypes[ext] || 'image/png',
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
          });
          return res.end(fs.readFileSync(fileToRead));
        }
      }

      // Servir manifest.json (PWA)
      if (req.method === 'GET' && (pathname === '/manifest.json' || pathname === '/site.webmanifest')) {
        const manifestPath = fs.existsSync(path.join(__dirname, 'public', 'manifest.json'))
          ? path.join(__dirname, 'public', 'manifest.json')
          : path.join(__dirname, 'web', 'public', 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
          return res.end(fs.readFileSync(manifestPath));
        }
      }

      // Servir logo da Comunidade Cristã Curados
      if (req.method === 'GET' && (pathname === '/logo.png' || pathname === '/public/logo.png' || pathname === '/home/logo.png')) {
        if (fs.existsSync(LOGO_FILE)) {
          const buf = fs.readFileSync(LOGO_FILE);
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0' });
          return res.end(buf);
        }
        if (logoBuffer) {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0' });
          return res.end(logoBuffer);
        }
      }

      // Rota raiz (/) e /home: Página institucional da Comunidade Cristã Curados
      if (req.method === 'GET' && (pathname === '/' || pathname === '/home' || pathname === '/home/' || pathname === '/home.html')) {
        if (fs.existsSync(HOME_HTML_FILE)) {
          let content = fs.readFileSync(HOME_HTML_FILE, 'utf8');
          content = limpezaEventos.filtrarHtmlEventosExpirados(content);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'"
          });
          return res.end(content);
        }
      }

      // Rota /ministerios (e variações como /ministérios): Página dedicada aos Ministérios da Comunidade Cristã Curados
      if (req.method === 'GET' && (
        pathname === '/ministerios' || pathname === '/ministerios/' || pathname === '/ministerios.html' ||
        decodedPathname === '/ministerios' || decodedPathname === '/ministerios/' || decodedPathname === '/ministerios.html' ||
        decodedPathname === '/ministérios' || decodedPathname === '/ministérios/' || decodedPathname === '/ministérios.html'
      )) {
        if (fs.existsSync(MINISTERIOS_HTML_FILE)) {
          let content = fs.readFileSync(MINISTERIOS_HTML_FILE, 'utf8');
          content = limpezaEventos.filtrarHtmlEventosExpirados(content);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'"
          });
          return res.end(content);
        }
      }

      // Rota /lideranca (e variações como /nossa-lideranca, /liderança): Página dedicada à Liderança da Comunidade Cristã Curados
      if (req.method === 'GET' && (
        pathname === '/lideranca' || pathname === '/lideranca/' || pathname === '/lideranca.html' ||
        pathname === '/nossa-lideranca' || pathname === '/nossa-lideranca/' || pathname === '/nossa-lideranca.html' ||
        decodedPathname === '/liderança' || decodedPathname === '/liderança/' || decodedPathname === '/liderança.html' ||
        decodedPathname === '/nossa-liderança' || decodedPathname === '/nossa-liderança/' || decodedPathname === '/nossa-liderança.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "lideranca.html"))
          ? path.join(__dirname, "public", "lideranca.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "lideranca.html")) ? path.join(__dirname, "web", "public", "lideranca.html") : LIDERANCA_HTML_FILE);
        if (fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'"
          });
          return res.end(content);
        }
      }

      // Rota /quemsomos (e variações): Nossa Identidade, Missão, Visão e Valores
      if (req.method === 'GET' && (
        pathname === '/quemsomos' || pathname === '/quemsomos/' || pathname === '/quemsomos.html' ||
        pathname === '/quem-somos' || pathname === '/quem-somos/' || pathname === '/quem-somos.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "quemsomos.html"))
          ? path.join(__dirname, "public", "quemsomos.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "quemsomos.html")) ? path.join(__dirname, "web", "public", "quemsomos.html") : QUEMSOMOS_HTML_FILE);
        if (fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'"
          });
          return res.end(content);
        }
      }

      // Rota /the-chosen (e variações como /thechosen): Evento The Chosen encerrado -> redireciona para a home
      if (
        pathname === '/the-chosen' || pathname === '/the-chosen/' || pathname === '/the-chosen.html' ||
        pathname === '/thechosen' || pathname === '/thechosen/' || pathname === '/thechosen.html'
      ) {
        res.writeHead(302, { Location: '/' });
        return res.end();
      }

      // APIs legadas de The Chosen respondem como evento encerrado / não encontrado
      if (pathname.startsWith('/the-chosen/')) {
        return sendJson(res, 404, { ok: false, message: 'Evento The Chosen encerrado.' });
      }

      // Rota pública para páginas dinâmicas de eventos: /evento/:slug
      if (req.method === 'GET' && pathname.startsWith('/evento/')) {
        const slug = decodeURIComponent(pathname.replace('/evento/', '')).replace(/\/$/, '');
        const evento = eventosGerenciador.buscarEventoPainelPorSlug(slug);
        let eventoJaPassou = false;
        if (evento && evento.dataEvento) {
          const partes = evento.dataEvento.trim().split(/[\/\-]/);
          if (partes.length === 3) {
            const dEv = partes[0].length === 4
              ? new Date(parseInt(partes[0], 10), parseInt(partes[1], 10) - 1, parseInt(partes[2], 10), 23, 59, 59)
              : new Date(parseInt(partes[2], 10), parseInt(partes[1], 10) - 1, parseInt(partes[0], 10), 23, 59, 59);
            if (!isNaN(dEv.getTime()) && dEv < new Date()) {
              eventoJaPassou = true;
            }
          }
        }
        if (evento && evento.ativo && !eventoJaPassou) {
          const html = eventosGerenciador.renderPaginaEventoHtml(evento);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline';"
          });
          return res.end(html);
        } else if (evento && (!evento.ativo || eventoJaPassou)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Evento Encerrado</title><style>body{background:#09090b;color:#f8fafc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;}</style></head><body><div><h1>Evento Encerrado</h1><p>${eventoJaPassou ? 'Este evento já foi realizado e suas inscrições foram encerradas.' : 'As inscrições para este evento foram encerradas.'}</p><p><a href="/" style="color:#00bcd4;">Voltar para a página inicial</a></p></div></body></html>`);
        } else {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Evento Não Encontrado</title><style>body{background:#09090b;color:#f8fafc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;}</style></head><body><div><h1>Evento não encontrado</h1><p><a href="/" style="color:#00bcd4;">Voltar para o início</a></p></div></body></html>`);
        }
      }

      // API pública para inscrição em evento dinâmico: POST /api/eventos/:slug/inscrever
      if (req.method === 'POST' && pathname.startsWith('/api/eventos/') && pathname.endsWith('/inscrever')) {
        try {
          const partes = pathname.split('/');
          const slug = partes[3];
          const evento = eventosGerenciador.buscarEventoPainelPorSlug(slug);
          let eventoPassouPost = false;
          if (evento && evento.dataEvento) {
            const p = evento.dataEvento.trim().split(/[\/\-]/);
            if (p.length === 3) {
              const d = p[0].length === 4
                ? new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 23, 59, 59)
                : new Date(parseInt(p[2], 10), parseInt(p[1], 10) - 1, parseInt(p[0], 10), 23, 59, 59);
              if (!isNaN(d.getTime()) && d < new Date()) eventoPassouPost = true;
            }
          }
          if (!evento || !evento.ativo || eventoPassouPost) {
            return sendJson(res, 400, { ok: false, message: 'Evento já realizado ou encerrado para novas inscrições.' });
          }
          const body = await parseRequestBody(req);
          const inscricao = await eventosGerenciador.salvarInscricaoEventoPainel({
            eventoId: evento.id,
            nome: body.nome,
            telefone: body.telefone,
            email: body.email,
            respostas: body.respostas
          });
          return sendJson(res, 200, { ok: true, message: 'Inscrição registrada com sucesso!', inscricao });
        } catch (errIns) {
          console.error('[Web] Erro ao inscrever em evento:', errIns.message);
          return sendJson(res, 400, { ok: false, message: errIns.message || 'Erro ao processar inscrição.' });
        }
      }

      // Rota pública: Culto de Mulheres (/mulheres, /culto-mulheres)
      if (req.method === 'GET' && (
        pathname === '/mulheres' || pathname === '/mulheres/' || pathname === '/mulheres.html' ||
        pathname === '/culto-mulheres' || pathname === '/culto-mulheres/' || pathname === '/culto-mulheres.html'
      )) {
        // Evento realizado em 24/10/2026: no dia seguinte à execução foi totalmente excluído
        res.writeHead(302, { 'Location': '/' });
        return res.end();
      }

      // API: Processamento de inscrição (/mulheres/api/inscrever)
      if (req.method === 'POST' && (pathname === '/mulheres/api/inscrever' || pathname === '/mulheres/inscrever')) {
        return sendJson(res, 400, { ok: false, code: 'EVENTO_ENCERRADO', message: 'As inscrições para o Culto de Mulheres foram encerradas pois o evento já foi realizado.' });
      }

      // API: Processamento de inscrição (/mulheres/api/inscrever)
      if (req.method === 'POST' && (pathname === '/mulheres/api/inscrever' || pathname === '/mulheres/inscrever')) {
        try {
          const body = await parseRequestBody(req);
          const { nome, email, telefone } = body || {};
          if (!nome || !email || !telefone) {
            return sendJson(res, 400, { ok: false, message: 'Nome, e-mail e telefone são obrigatórios.' });
          }

          const resultadoPlanilha = await cultoMulheres.enviarInscricaoPlanilhaMulheres({ nome, email, telefone });

          if (resultadoPlanilha.ja_inscrito) {
            return sendJson(res, 200, {
              ok: false,
              ja_inscrito: true,
              message: 'Este e-mail já está cadastrado para o Culto de Mulheres!'
            });
          }

          if (resultadoPlanilha.ok || resultadoPlanilha.status === 'success') {
            const inscricao = cultoMulheres.salvarInscricaoMulheres({
              nome,
              email,
              telefone,
              whatsappConfirmacaoEnviado: 0
            });

            // Disparo de confirmação oficial no WhatsApp da participante
            try {
              const botClient = typeof getClient === 'function' ? getClient() : null;
              if (botClient) {
                cultoMulheresNotificacoes.enviarMensagemConfirmacaoInscricaoMulheres(botClient, { nome, telefone, email })
                  .catch(errZap => console.error('[Culto Mulheres] Erro no envio WhatsApp:', errZap.message));
              }
            } catch (errDisparo) {
              console.error('[Culto Mulheres] Erro ao obter cliente WhatsApp:', errDisparo.message);
            }

            return sendJson(res, 200, {
              ok: true,
              ja_inscrito: false,
              message: 'Inscrição realizada com sucesso!',
              inscricao
            });
          }

          return sendJson(res, 500, { ok: false, message: resultadoPlanilha.message || 'Erro ao salvar na planilha.' });
        } catch (err) {
          console.error('[Culto Mulheres] Erro ao processar inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro interno ao processar inscrição.' });
        }
      }

      // API: Listagem de inscritas e estatísticas (/mulheres/api/inscritas)
      if (req.method === 'GET' && pathname === '/mulheres/api/inscritas') {
        try {
          const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
          const shouldSync = parsedUrl.searchParams.get('sync') === '1' || cultoMulheres.listarInscricoesMulheres().length === 0;
          if (shouldSync && typeof cultoMulheres.sincronizarInscricoesComNuvem === 'function') {
            await cultoMulheres.sincronizarInscricoesComNuvem().catch(err => {
              console.warn('[Web] Aviso ao sincronizar com planilha em /mulheres/api/inscritas:', err.message);
            });
          }

          const inscricoes = cultoMulheres.listarInscricoesMulheres();
          const stats = cultoMulheres.obterEstatisticasMulheres();
          return sendJson(res, 200, { ok: true, inscricoes, stats });
        } catch (err) {
          console.error('[Culto Mulheres] Erro ao listar inscritas:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao listar inscritas.' });
        }
      }

      // API: Sincronização manual com a planilha do Google (Secretaria)
      if (req.method === 'POST' && pathname === '/mulheres/api/sincronizar') {
        if (!isAuthenticated(req)) {
          return sendJson(res, 401, { ok: false, message: 'Não autorizado.' });
        }
        try {
          const resultado = typeof cultoMulheres.sincronizarInscricoesComNuvem === 'function'
            ? await cultoMulheres.sincronizarInscricoesComNuvem()
            : { ok: false, message: 'Função de sincronização não disponível.' };
          return sendJson(res, resultado.ok ? 200 : 500, resultado);
        } catch (err) {
          console.error('[Web] Erro ao sincronizar Culto de Mulheres com Google Sheets:', err.message);
          return sendJson(res, 500, { ok: false, message: err.message });
        }
      }

      // API: Relatório / Exportação PDF (/mulheres/api/relatorio-pdf, /mulheres/relatorio-pdf)
      if (req.method === 'GET' && (pathname === '/mulheres/api/relatorio-pdf' || pathname === '/mulheres/relatorio-pdf')) {
        try {
          const html = cultoMulheres.renderMulheresPdfHtml();
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com;"
          });
          return res.end(html);
        } catch (errPdf) {
          console.error('[Culto Mulheres] Erro ao gerar PDF:', errPdf);
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Erro ao gerar relatório PDF.');
        }
      }

      // API: Excluir inscrição (/mulheres/api/excluir-inscricao ou DELETE /mulheres/api/inscricoes/:id)
      if ((req.method === 'POST' && pathname === '/mulheres/api/excluir-inscricao') ||
        (req.method === 'DELETE' && pathname.startsWith('/mulheres/api/inscricoes/'))) {
        try {
          let termo = null;
          if (req.method === 'DELETE') {
            termo = decodeURIComponent(pathname.replace('/mulheres/api/inscricoes/', ''));
          } else {
            const body = await parseRequestBody(req);
            termo = body?.id || body?.email;
          }
          if (!termo) {
            return sendJson(res, 400, { ok: false, message: 'ID ou e-mail da inscrição não informado.' });
          }
          const inscricaoParaExcluir = cultoMulheres.buscarInscricaoMulheresPorEmail(termo) || { id: termo, email: termo };
          const removido = cultoMulheres.excluirInscricaoMulheres(termo);
          if (removido) {
            if (typeof cultoMulheres.excluirInscricaoPlanilhaMulheres === 'function') {
              cultoMulheres.excluirInscricaoPlanilhaMulheres(inscricaoParaExcluir).catch(() => { });
            }
            return sendJson(res, 200, { ok: true, message: 'Inscrição removida com sucesso.' });
          } else {
            return sendJson(res, 404, { ok: false, message: 'Inscrição não encontrada.' });
          }
        } catch (err) {
          console.error('[Culto Mulheres] Erro ao excluir inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao excluir inscrição.' });
        }
      }

      // API: Listagem de inscritos e estatísticas do Dia das Crianças (/criancas/api/inscritas)
      if (req.method === 'GET' && pathname === '/criancas/api/inscritas') {
        try {
          const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
          const shouldSync = parsedUrl.searchParams.get('sync') === '1' || diaDasCriancas.listarInscricoesCriancas().length === 0;
          if (shouldSync && typeof diaDasCriancas.sincronizarInscricoesComNuvem === 'function') {
            await diaDasCriancas.sincronizarInscricoesComNuvem().catch(err => {
              console.warn('[Web] Aviso ao sincronizar com planilha em /criancas/api/inscritas:', err.message);
            });
          }

          const inscricoes = diaDasCriancas.listarInscricoesCriancas();
          const stats = diaDasCriancas.obterEstatisticasCriancas();
          return sendJson(res, 200, { ok: true, inscricoes, stats });
        } catch (err) {
          console.error('[Dia das Crianças] Erro ao listar inscritos:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao listar inscritos.' });
        }
      }

      // API: Sincronização manual com a planilha do Google (Secretaria - Crianças)
      if (req.method === 'POST' && pathname === '/criancas/api/sincronizar') {
        if (!isAuthenticated(req)) {
          return sendJson(res, 401, { ok: false, message: 'Não autorizado.' });
        }
        try {
          const resultado = typeof diaDasCriancas.sincronizarInscricoesComNuvem === 'function'
            ? await diaDasCriancas.sincronizarInscricoesComNuvem()
            : { ok: false, message: 'Função de sincronização não disponível.' };
          return sendJson(res, resultado.ok ? 200 : 500, resultado);
        } catch (err) {
          console.error('[Web] Erro ao sincronizar Dia das Crianças com Google Sheets:', err.message);
          return sendJson(res, 500, { ok: false, message: err.message });
        }
      }

      // API: Relatório / Exportação PDF (/criancas/api/relatorio-pdf, /criancas/relatorio-pdf)
      if (req.method === 'GET' && (pathname === '/criancas/api/relatorio-pdf' || pathname === '/criancas/relatorio-pdf')) {
        try {
          const html = diaDasCriancas.renderCriancasPdfHtml();
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com;"
          });
          return res.end(html);
        } catch (errPdf) {
          console.error('[Dia das Crianças] Erro ao gerar PDF:', errPdf);
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Erro ao gerar relatório PDF.');
        }
      }

      // API: Excluir inscrição de criança (/criancas/api/excluir-inscricao ou DELETE /criancas/api/inscricoes/:id)
      if ((req.method === 'POST' && pathname === '/criancas/api/excluir-inscricao') ||
        (req.method === 'DELETE' && pathname.startsWith('/criancas/api/inscricoes/'))) {
        try {
          let termo = null;
          if (req.method === 'DELETE') {
            termo = decodeURIComponent(pathname.replace('/criancas/api/inscricoes/', ''));
          } else {
            const body = await parseRequestBody(req);
            termo = body?.id;
          }
          if (!termo) {
            return sendJson(res, 400, { ok: false, message: 'ID da inscrição não informado.' });
          }
          const removido = diaDasCriancas.excluirInscricaoCriancas(termo);
          if (removido) {
            return sendJson(res, 200, { ok: true, message: 'Inscrição removida com sucesso.' });
          } else {
            return sendJson(res, 404, { ok: false, message: 'Inscrição não encontrada.' });
          }
        } catch (err) {
          console.error('[Dia das Crianças] Erro ao excluir inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao excluir inscrição.' });
        }
      }

      // Rota pública: Saúde da Mulher — Palestra + Pilates (/saude-da-mulher, /saude-mulher, /pilates)
      if (req.method === 'GET' && (
        pathname === '/saude-da-mulher' || pathname === '/saude-da-mulher/' || pathname === '/saude-da-mulher.html' ||
        pathname === '/saude-mulher' || pathname === '/saude-mulher/' || pathname === '/saude-mulher.html' ||
        pathname === '/pilates' || pathname === '/pilates/' || pathname === '/pilates.html'
      )) {
        if (typeof saudeMulher.isEventoExpirado === 'function' && saudeMulher.isEventoExpirado()) {
          // Evento realizado em 31/10/2026: no próximo dia após a execução (a partir de 01/11), é totalmente excluído
          res.writeHead(302, { 'Location': '/' });
          return res.end();
        }

        const fileToServe = fs.existsSync(path.join(__dirname, "public", "saude-da-mulher.html"))
          ? path.join(__dirname, "public", "saude-da-mulher.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "saude-da-mulher.html")) ? path.join(__dirname, "web", "public", "saude-da-mulher.html") : SAUDE_MULHER_HTML_FILE);
        if (fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self' https://script.google.com https://script.googleusercontent.com"
          });
          return res.end(content);
        }
      }

      // Rota para Líderes & Professora de Pilates: Fichas de Anamnese organizadas (/saude-da-mulher/fichas, /pilates/fichas, /saude-mulher/fichas, /fichas-pilates)
      if (req.method === 'GET' && (
        pathname === '/saude-da-mulher/fichas' || pathname === '/saude-da-mulher/fichas/' ||
        pathname === '/saude-mulher/fichas' || pathname === '/saude-mulher/fichas/' ||
        pathname === '/pilates/fichas' || pathname === '/pilates/fichas/' ||
        pathname === '/fichas-pilates' || pathname === '/fichas-pilates.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "fichas-pilates.html"))
          ? path.join(__dirname, "public", "fichas-pilates.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "fichas-pilates.html")) ? path.join(__dirname, "web", "public", "fichas-pilates.html") : null);
        if (fileToServe && fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // API: Processamento de inscrição e anamnese (/saude-mulher/api/inscrever)
      if (req.method === 'POST' && (pathname === '/saude-mulher/api/inscrever' || pathname === '/saude-mulher/inscrever')) {
        try {
          if (typeof saudeMulher.estaoInscricoesAbertas === 'function' && !saudeMulher.estaoInscricoesAbertas()) {
            return sendJson(res, 400, {
              ok: false,
              code: 'INSCRICOES_ENCERRADAS',
              message: 'As inscrições para a aula de Pilates do evento Saúde da Mulher foram encerradas no dia 29/10/2026.'
            });
          }

          const body = await parseRequestBody(req);
          const { nome, idade, telefone } = body || {};
          if (!nome || !idade || !telefone) {
            return sendJson(res, 400, { ok: false, message: 'Nome, idade e telefone são obrigatórios.' });
          }

          const inscricao = saudeMulher.salvarInscricaoSaudeMulher(body);

          // Envia para o Web App do Google Apps Script se configurado
          let resultadoPlanilha = { ok: false };
          try {
            resultadoPlanilha = await saudeMulher.enviarInscricaoPlanilhaSaudeMulher(body);
          } catch (errSheet) {
            console.warn('[Saúde da Mulher] Aviso ao salvar na planilha:', errSheet.message);
          }

          // Disparo de confirmação amigável no WhatsApp se o bot estiver conectado
          try {
            const botClient = typeof getClient === 'function' ? getClient() : null;
            if (botClient && botClient.info) {
              const msgZap = saudeMulher.montarMensagemConfirmacaoSaudeMulher(body);
              const numLimpo = String(telefone).replace(/\D/g, '');
              const chatId = numLimpo.includes('@') ? numLimpo : `${numLimpo.startsWith('55') ? numLimpo : '55' + numLimpo}@c.us`;
              botClient.sendMessage(chatId, msgZap)
                .then(() => saudeMulher.marcarConfirmacaoSaudeMulherEnviada(inscricao.id))
                .catch(errZap => console.warn('[Saúde da Mulher] Aviso no envio WhatsApp:', errZap.message));

              // Se a integração com a planilha falhar, notifica o grupo da Secretaria
              if (!resultadoPlanilha?.ok) {
                const msgAlertaSecretaria = saudeMulher.montarAlertaErroPlanilhaSecretaria(body, resultadoPlanilha?.message);
                notificarSecretaria(botClient, msgAlertaSecretaria)
                  .catch(errSec => console.warn('[Saúde da Mulher] Erro ao avisar grupo da secretaria:', errSec.message));
              }
            }
          } catch (errDisparo) {
            console.warn('[Saúde da Mulher] Bot WhatsApp não disponível para confirmação imediata');
          }

          return sendJson(res, 200, {
            ok: true,
            message: 'Inscrição realizada com sucesso!',
            salvoNaPlanilha: Boolean(resultadoPlanilha?.ok),
            avisoPlanilha: '',
            inscricao
          });
        } catch (err) {
          console.error('[Saúde da Mulher] Erro ao processar inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro interno ao processar inscrição.' });
        }
      }

      // API: Listagem de inscritas e estatísticas (/saude-mulher/api/inscritas)
      if (req.method === 'GET' && pathname === '/saude-mulher/api/inscritas') {
        try {
          const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
          const shouldSync = parsedUrl.searchParams.get('sync') === '1' || saudeMulher.listarInscricoesSaudeMulher().length === 0;
          if (shouldSync && typeof saudeMulher.sincronizarInscricoesComNuvemSaudeMulher === 'function') {
            await saudeMulher.sincronizarInscricoesComNuvemSaudeMulher().catch(err => {
              console.warn('[Web] Aviso ao sincronizar com planilha em /saude-mulher/api/inscritas:', err.message);
            });
          }

          const inscricoes = saudeMulher.listarInscricoesSaudeMulher();
          const stats = saudeMulher.obterEstatisticasSaudeMulher();
          return sendJson(res, 200, { ok: true, inscricoes, stats });
        } catch (err) {
          console.error('[Saúde da Mulher] Erro ao listar inscritas:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao listar inscritas.' });
        }
      }

      // API: Sincronização manual com a planilha do Google (Secretaria - Saúde da Mulher)
      if (req.method === 'POST' && pathname === '/saude-mulher/api/sincronizar') {
        if (!isAuthenticated(req)) {
          return sendJson(res, 401, { ok: false, message: 'Não autorizado.' });
        }
        try {
          const resultado = await saudeMulher.sincronizarInscricoesComNuvemSaudeMulher();
          return sendJson(res, resultado.ok ? 200 : 500, resultado);
        } catch (err) {
          console.error('[Web] Erro ao sincronizar Saúde da Mulher com Google Sheets:', err.message);
          return sendJson(res, 500, { ok: false, message: err.message });
        }
      }

      // API: Relatório / Exportação PDF (/saude-mulher/api/relatorio-pdf, /saude-mulher/relatorio-pdf)
      if (req.method === 'GET' && (pathname === '/saude-mulher/api/relatorio-pdf' || pathname === '/saude-mulher/relatorio-pdf')) {
        try {
          const html = saudeMulher.renderSaudeMulherPdfHtml();
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com;"
          });
          return res.end(html);
        } catch (errPdf) {
          console.error('[Saúde da Mulher] Erro ao gerar PDF:', errPdf);
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Erro ao gerar relatório PDF.');
        }
      }

      // API: Excluir inscrição (/saude-mulher/api/excluir-inscricao ou DELETE /saude-mulher/api/inscricoes/:id)
      if ((req.method === 'POST' && pathname === '/saude-mulher/api/excluir-inscricao') ||
        (req.method === 'DELETE' && pathname.startsWith('/saude-mulher/api/inscricoes/'))) {
        try {
          let termo = null;
          if (req.method === 'DELETE') {
            termo = decodeURIComponent(pathname.replace('/saude-mulher/api/inscricoes/', ''));
          } else {
            const body = await parseRequestBody(req);
            termo = body?.id;
          }
          if (!termo) {
            return sendJson(res, 400, { ok: false, message: 'ID da inscrição não informado.' });
          }
          const removido = saudeMulher.excluirInscricaoSaudeMulher(termo);
          if (removido) {
            return sendJson(res, 200, { ok: true, message: 'Inscrição removida com sucesso.' });
          } else {
            return sendJson(res, 404, { ok: false, message: 'Inscrição não encontrada.' });
          }
        } catch (err) {
          console.error('[Saúde da Mulher] Erro ao excluir inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao excluir inscrição.' });
        }
      }

      // Rota para Líderes: Fichas do Culto de Mulheres (/mulheres/fichas, /mulheres/inscritas, /culto-mulheres/fichas)
      if (req.method === 'GET' && (
        pathname === '/mulheres/fichas' || pathname === '/mulheres/fichas/' ||
        pathname === '/mulheres/inscritas' || pathname === '/mulheres/inscritas/' ||
        pathname === '/culto-mulheres/fichas' || pathname === '/culto-mulheres/fichas/' ||
        pathname === '/fichas-mulheres' || pathname === '/fichas-mulheres.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "fichas-mulheres.html"))
          ? path.join(__dirname, "public", "fichas-mulheres.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "fichas-mulheres.html")) ? path.join(__dirname, "web", "public", "fichas-mulheres.html") : FICHAS_MULHERES_HTML_FILE);
        if (fileToServe && fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // Rota para Líderes: Fichas do Especial Dia das Crianças (/criancas/fichas, /criancas/inscritos)
      if (req.method === 'GET' && (
        pathname === '/criancas/fichas' || pathname === '/criancas/fichas/' ||
        pathname === '/criancas/inscritos' || pathname === '/criancas/inscritos/' ||
        pathname === '/dia-das-criancas/fichas' || pathname === '/dia-das-criancas/fichas/' ||
        pathname === '/fichas-criancas' || pathname === '/fichas-criancas.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "fichas-criancas.html"))
          ? path.join(__dirname, "public", "fichas-criancas.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "fichas-criancas.html")) ? path.join(__dirname, "web", "public", "fichas-criancas.html") : FICHAS_CRIANCAS_HTML_FILE);
        if (fileToServe && fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // Rota pública: Treinamento de Intercessão (/treinamento-de-intercessao, /treinamento-intercessao, /intercessao)
      if (req.method === 'GET' && (
        pathname === '/treinamento-de-intercessao' || pathname === '/treinamento-de-intercessao/' || pathname === '/treinamento-de-intercessao.html' ||
        pathname === '/treinamento-intercessao' || pathname === '/treinamento-intercessao/' || pathname === '/treinamento-intercessao.html' ||
        pathname === '/intercessao' || pathname === '/intercessao/' || pathname === '/intercessao.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "treinamento-de-intercessao.html"))
          ? path.join(__dirname, "public", "treinamento-de-intercessao.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "treinamento-de-intercessao.html")) ? path.join(__dirname, "web", "public", "treinamento-de-intercessao.html") : INTERCESSAO_HTML_FILE);
        if (fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self' https://script.google.com https://script.googleusercontent.com"
          });
          return res.end(content);
        }
      }

      // Rota para Líderes: Fichas do Treinamento de Intercessão (/intercessao/fichas, /intercessao/inscritos)
      if (req.method === 'GET' && (
        pathname === '/intercessao/fichas' || pathname === '/intercessao/fichas/' ||
        pathname === '/intercessao/inscritos' || pathname === '/intercessao/inscritos/' ||
        pathname === '/fichas-intercessao' || pathname === '/fichas-intercessao.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "fichas-intercessao.html"))
          ? path.join(__dirname, "public", "fichas-intercessao.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "fichas-intercessao.html")) ? path.join(__dirname, "web", "public", "fichas-intercessao.html") : FICHAS_INTERCESSAO_HTML_FILE);
        if (fileToServe && fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // API: Inscrição Treinamento de Intercessão (/intercessao/api/inscrever)
      if (req.method === 'POST' && (pathname === '/intercessao/api/inscrever' || pathname === '/intercessao/inscrever')) {
        try {
          if (typeof treinamentoIntercessao.verificarInscricoesAbertasIntercessao === 'function' && !treinamentoIntercessao.verificarInscricoesAbertasIntercessao()) {
            return sendJson(res, 400, {
              ok: false,
              message: 'As inscrições para o Treinamento de Intercessão foram encerradas no dia 05 de Novembro de 2026.'
            });
          }

          const body = await parseRequestBody(req);
          const { nome, telefone } = body || {};
          if (!nome || !telefone) {
            return sendJson(res, 400, { ok: false, message: 'Nome e telefone são obrigatórios.' });
          }

          const inscricao = treinamentoIntercessao.salvarInscricaoIntercessao(body);

          // Sincroniza com Google Apps Script
          let resultadoPlanilha = { ok: false };
          try {
            resultadoPlanilha = await treinamentoIntercessao.enviarInscricaoPlanilhaIntercessao(body);
          } catch (errSheet) {
            console.warn('[Treinamento Intercessão] Aviso ao salvar na planilha:', errSheet.message);
          }

          // Disparo de confirmação no WhatsApp se o bot estiver conectado
          try {
            const botClient = typeof getClient === 'function' ? getClient() : null;
            if (botClient && botClient.info) {
              const msgZap = treinamentoIntercessao.montarMensagemConfirmacaoIntercessao(body);
              const numLimpo = String(telefone).replace(/\D/g, '');
              const chatId = numLimpo.includes('@') ? numLimpo : `${numLimpo.startsWith('55') ? numLimpo : '55' + numLimpo}@c.us`;
              botClient.sendMessage(chatId, msgZap)
                .then(() => treinamentoIntercessao.marcarConfirmacaoIntercessaoEnviada(inscricao.id))
                .catch(errZap => console.warn('[Treinamento Intercessão] Aviso no envio WhatsApp:', errZap.message));
            }
          } catch (errDisparo) {
            console.warn('[Treinamento Intercessão] Bot WhatsApp não disponível para confirmação imediata');
          }

          return sendJson(res, 200, {
            ok: true,
            message: 'Inscrição realizada com sucesso!',
            salvoNaPlanilha: Boolean(resultadoPlanilha?.ok),
            inscricao
          });
        } catch (err) {
          console.error('[Treinamento Intercessão] Erro ao processar inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro interno ao processar inscrição.' });
        }
      }

      // API: Listagem de inscritos (/intercessao/api/inscritos)
      if (req.method === 'GET' && pathname === '/intercessao/api/inscritos') {
        try {
          const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
          const shouldSync = parsedUrl.searchParams.get('sync') === '1' || treinamentoIntercessao.listarInscricoesIntercessao().length === 0;
          if (shouldSync && typeof treinamentoIntercessao.sincronizarInscricoesComNuvemIntercessao === 'function') {
            await treinamentoIntercessao.sincronizarInscricoesComNuvemIntercessao().catch(err => {
              console.warn('[Web] Aviso ao sincronizar com planilha em /intercessao/api/inscritos:', err.message);
            });
          }

          const inscricoes = treinamentoIntercessao.listarInscricoesIntercessao();
          const stats = treinamentoIntercessao.obterEstatisticasIntercessao();
          return sendJson(res, 200, { ok: true, inscricoes, stats });
        } catch (err) {
          console.error('[Treinamento Intercessão] Erro ao listar inscritos:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao listar inscritos.' });
        }
      }

      // API: Sincronização manual com a planilha do Google (Secretaria - Intercessão)
      if (req.method === 'POST' && pathname === '/intercessao/api/sincronizar') {
        if (!isAuthenticated(req)) {
          return sendJson(res, 401, { ok: false, message: 'Não autorizado.' });
        }
        try {
          const resultado = await treinamentoIntercessao.sincronizarInscricoesComNuvemIntercessao();
          return sendJson(res, resultado.ok ? 200 : 500, resultado);
        } catch (err) {
          console.error('[Web] Erro ao sincronizar Intercessão com Google Sheets:', err.message);
          return sendJson(res, 500, { ok: false, message: err.message });
        }
      }

      // API: Relatório / Exportação PDF (/intercessao/api/relatorio-pdf)
      if (req.method === 'GET' && (pathname === '/intercessao/api/relatorio-pdf' || pathname === '/intercessao/relatorio-pdf')) {
        try {
          const html = treinamentoIntercessao.renderIntercessaoPdfHtml();
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com;"
          });
          return res.end(html);
        } catch (errPdf) {
          console.error('[Treinamento Intercessão] Erro ao gerar PDF:', errPdf);
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Erro ao gerar relatório PDF.');
        }
      }

      // API: Excluir inscrição (/intercessao/api/excluir-inscricao ou DELETE /intercessao/api/inscricoes/:id)
      if ((req.method === 'POST' && pathname === '/intercessao/api/excluir-inscricao') ||
        (req.method === 'DELETE' && pathname.startsWith('/intercessao/api/inscricoes/'))) {
        try {
          let termo = null;
          if (req.method === 'DELETE') {
            termo = decodeURIComponent(pathname.replace('/intercessao/api/inscricoes/', ''));
          } else {
            const body = await parseRequestBody(req);
            termo = body?.id;
          }
          if (!termo) {
            return sendJson(res, 400, { ok: false, message: 'ID da inscrição não informado.' });
          }
          const removido = treinamentoIntercessao.excluirInscricaoIntercessao(termo);
          if (removido) {
            return sendJson(res, 200, { ok: true, message: 'Inscrição removida com sucesso.' });
          } else {
            return sendJson(res, 404, { ok: false, message: 'Inscrição não encontrada.' });
          }
        } catch (err) {
          console.error('[Treinamento Intercessão] Erro ao excluir inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao excluir inscrição.' });
        }
      }

      // Rota pública: À Mesa - Rede de Mulheres (/a-mesa, /mulheres-a-mesa)
      if (req.method === 'GET' && (
        pathname === '/a-mesa' || pathname === '/a-mesa/' || pathname === '/a-mesa.html' ||
        pathname === '/mulheres-a-mesa' || pathname === '/mulheres-a-mesa/'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "a-mesa.html"))
          ? path.join(__dirname, "public", "a-mesa.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "a-mesa.html")) ? path.join(__dirname, "web", "public", "a-mesa.html") : A_MESA_HTML_FILE);
        if (fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // API: Inscrição À Mesa (/a-mesa/api/inscrever)
      if (req.method === 'POST' && (pathname === '/a-mesa/api/inscrever' || pathname === '/a-mesa/inscrever')) {
        try {
          if (eventoAMesa.isEventoExpirado()) {
            return sendJson(res, 400, {
              ok: false,
              message: 'As inscrições para o evento À Mesa foram encerradas.'
            });
          }

          const body = await parseRequestBody(req);
          const { nome, telefone } = body || {};
          if (!nome || !telefone) {
            return sendJson(res, 400, { ok: false, message: 'Nome completo e telefone são obrigatórios.' });
          }

          const inscricao = eventoAMesa.salvarInscricaoAMesa({ nome, telefone });

          // Sincroniza em background com o Google Sheets (se configurado)
          try {
            eventoAMesa.enviarInscricaoPlanilhaAMesa({ nome: inscricao.nome, telefone })
              .catch(errSheet => console.warn('[Evento À Mesa] Aviso ao enviar para Google Sheets:', errSheet.message));
          } catch (_) {}

          // Disparo de confirmação automática no WhatsApp da participante
          try {
            const botClient = typeof getClient === 'function' ? getClient() : null;
            if (botClient && botClient.info) {
              const msgZap = eventoAMesa.montarMensagemConfirmacaoAMesa({ nome: inscricao.nome, telefone });
              const numLimpo = String(telefone).replace(/\D/g, '');
              const chatId = numLimpo.includes('@') ? numLimpo : `${numLimpo.startsWith('55') ? numLimpo : '55' + numLimpo}@c.us`;
              botClient.sendMessage(chatId, msgZap)
                .then(() => eventoAMesa.marcarConfirmacaoWhatsAppEnviada(inscricao.id))
                .catch(errZap => console.warn('[Evento À Mesa] Aviso no envio WhatsApp:', errZap.message));
            }
          } catch (errDisparo) {
            console.warn('[Evento À Mesa] Bot WhatsApp não disponível para confirmação imediata');
          }

          return sendJson(res, 200, {
            ok: true,
            message: inscricao.mensagem,
            data: inscricao
          });
        } catch (err) {
          console.error('[Evento À Mesa] Erro ao salvar inscrição:', err);
          return sendJson(res, 400, { ok: false, message: err.message || 'Erro ao processar inscrição.' });
        }
      }

      // API: Listar Inscrições À Mesa (/a-mesa/api/inscritas)
      if (req.method === 'GET' && pathname === '/a-mesa/api/inscritas') {
        try {
          const inscritas = eventoAMesa.listarInscricoesAMesa();
          const stats = eventoAMesa.obterEstatisticasAMesa();
          return sendJson(res, 200, {
            ok: true,
            total: stats.totalInscritas,
            evento: stats,
            inscritas
          });
        } catch (err) {
          return sendJson(res, 500, { ok: false, message: 'Erro ao listar inscrições.' });
        }
      }

      // API: Cancelar/Excluir Inscrição À Mesa
      if ((req.method === 'POST' && pathname === '/a-mesa/api/excluir-inscricao') ||
          (req.method === 'DELETE' && pathname.startsWith('/a-mesa/api/inscricoes/'))) {
        try {
          let id = null;
          if (req.method === 'DELETE') {
            const parts = pathname.split('/');
            id = parseInt(parts[parts.length - 1], 10);
          } else {
            const body = await parseRequestBody(req);
            id = body.id ? parseInt(body.id, 10) : null;
          }

          if (!id || isNaN(id)) {
            return sendJson(res, 400, { ok: false, message: 'ID da inscrição inválido.' });
          }

          const excluido = eventoAMesa.excluirInscricaoAMesa(id);
          if (excluido) {
            return sendJson(res, 200, { ok: true, message: 'Inscrição cancelada com sucesso.' });
          } else {
            return sendJson(res, 404, { ok: false, message: 'Inscrição não encontrada.' });
          }
        } catch (err) {
          console.error('[Evento À Mesa] Erro ao excluir inscrição:', err);
          return sendJson(res, 500, { ok: false, message: 'Erro ao excluir inscrição.' });
        }
      }

      // Rota para Líderes: Painel e Planilha de Inscritas do Encontro À Mesa (/a-mesa/fichas, /a-mesa/planilha, /fichas-a-mesa)
      if (req.method === 'GET' && (
        pathname === '/a-mesa/fichas' || pathname === '/a-mesa/fichas/' ||
        pathname === '/a-mesa/planilha' || pathname === '/a-mesa/planilha/' ||
        pathname === '/a-mesa/inscritas-painel' || pathname === '/a-mesa/inscritas-painel/' ||
        pathname === '/fichas-a-mesa' || pathname === '/fichas-a-mesa.html'
      )) {
        const fileToServe = fs.existsSync(path.join(__dirname, "public", "fichas-a-mesa.html"))
          ? path.join(__dirname, "public", "fichas-a-mesa.html")
          : (fs.existsSync(path.join(__dirname, "web", "public", "fichas-a-mesa.html")) ? path.join(__dirname, "web", "public", "fichas-a-mesa.html") : FICHAS_A_MESA_HTML_FILE);
        if (fileToServe && fs.existsSync(fileToServe)) {
          const content = fs.readFileSync(fileToServe, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'"
          });
          return res.end(content);
        }
      }

      // API: Exportar Planilha / CSV de Inscritas do Encontro À Mesa (/a-mesa/api/exportar-csv)
      if (req.method === 'GET' && (
        pathname === '/a-mesa/api/exportar-csv' || pathname === '/a-mesa/api/planilha-csv' ||
        pathname === '/a-mesa/exportar' || pathname === '/a-mesa/planilha.csv'
      )) {
        try {
          const csv = eventoAMesa.exportarCsvInscricoesAMesa();
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="Inscricoes_A_Mesa_Rede_Mulheres.csv"',
            'X-Content-Type-Options': 'nosniff'
          });
          return res.end(csv);
        } catch (errCsv) {
          console.error('[Evento À Mesa] Erro ao exportar CSV:', errCsv);
          return sendJson(res, 500, { ok: false, message: 'Erro ao gerar planilha CSV.' });
        }
      }

      // API: Sincronizar com Planilha Google (/a-mesa/api/sincronizar)
      if (req.method === 'POST' && (pathname === '/a-mesa/api/sincronizar' || pathname === '/a-mesa/sincronizar')) {
        try {
          const resSync = await eventoAMesa.sincronizarInscricoesComNuvemAMesa();
          return sendJson(res, resSync.ok ? 200 : 500, resSync);
        } catch (errSync) {
          console.error('[Evento À Mesa] Erro ao sincronizar com Google Sheets:', errSync);
          return sendJson(res, 500, { ok: false, message: errSync.message });
        }
      }

      if (req.method === 'GET' && pathname === '/secretaria/login') {
        return sendHtml(res, renderLoginHtml());
      }
      if (req.method === 'GET' && (pathname === '/gestao/login' || pathname === '/login')) {
        return sendHtml(res, renderLoginHtml("", { portal: 'gestao' }));
      }
      if (req.method === 'POST' && (pathname === '/secretaria/login' || pathname === '/gestao/login')) {
        try {
          const body = await parseRequestBody(req);
          const username = body.username?.trim();
          const password = body.password?.trim();

          if (loginRateLimiter.isBlocked(ip)) {
            console.warn(`[Web] Rate limit atingido para o IP: ${sanitizarParaLog(ip)}`); // NOSONAR
            return sendJson(res, 429, { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' });
          }

          const user = findUser(username);
          if (!user) {
            console.warn(`[Web] Login falhou: Usuário '${sanitizarParaLog(username)}' não encontrado (IP: ${sanitizarParaLog(ip)})`); // NOSONAR
          } else {
            const isPasswordValid = await validatePassword(password, user.salt, user.hash);
            const isActive = (user.status === 'active' || user.status === undefined);

            if (isPasswordValid && isActive) {
              // Verifica elegibilidade de cargos em lideres (quem é apenas membro não tem acesso)
              let lider = null;
              try {
                const lideres = loadLideres();
                const telAlvo = String(user.telefone || user.username || "").replace(/\D/g, "");
                for (const l of Object.values(lideres)) {
                  const lTel = String(l.telefone || "").replace(/\D/g, "");
                  if (lTel && (lTel === telAlvo || (telAlvo.length >= 8 && lTel.endsWith(telAlvo.slice(-8))))) {
                    lider = l;
                    break;
                  }
                }
                if (!lider && user.nome) {
                  const nNorm = user.nome.toLowerCase().trim();
                  for (const l of Object.values(lideres)) {
                    if (String(l.nome || "").toLowerCase().trim() === nNorm) {
                      lider = l;
                      break;
                    }
                  }
                }
              } catch (_) { }

              const ehAdminGeral = user.role === 'admin' || user.username === 'gabriela' || user.username === 'isabelly' || (lider && lider.nome && (lider.nome.toLowerCase().includes('diniz') || lider.nome.toLowerCase().includes('isabelly')));
              const usuarioParaAvaliar = lider || user;
              const autorizadoLideranca = ehAdminGeral || (isLiderOuPastorValido ? isLiderOuPastorValido(usuarioParaAvaliar) : false);

              if (!autorizadoLideranca) {
                return sendJson(res, 403, {
                  ok: false,
                  message: "❌ Acesso não autorizado: Seu cadastro consta como Membro da igreja. O acesso a este painel é exclusivo para Líderes, Pastores e Diretores."
                });
              }

              let nomeSessao = user.nome || lider?.nome || user.username;
              let telSessao = user.telefone || lider?.telefone || '';
              let roleSessao = user.role;

              // Caso especial: Gabriela Diniz (Secretaria & Administradora)
              if (user.username === 'gabriela' || user.username === 'gabrieladiniz' || telSessao === '5511942685501' || (nomeSessao && nomeSessao.toLowerCase().includes('diniz'))) {
                nomeSessao = 'Gabriela Diniz';
                telSessao = '5511942685501';
                roleSessao = 'admin';
              }

              // Caso especial: Isabelly Lacerda (Secretaria & Diretora)
              if (user.username === 'isabelly' || user.username === 'isabellylacerda' || telSessao === '5511970498716' || (nomeSessao && nomeSessao.toLowerCase().includes('isabelly'))) {
                nomeSessao = 'Isabelly Lacerda';
                telSessao = '5511970498716';
                roleSessao = 'admin';
              }

              const isGestao = pathname.startsWith('/gestao');
              const autorizadaSecretaria = isSecretariaAutorizada({
                username: user.username,
                nome: nomeSessao,
                telefone: telSessao,
                role: roleSessao
              });

              const token = createSession(user.username, roleSessao, user.status, nomeSessao, telSessao);
              loginRateLimiter.reset(ip);
              setSessionCookie(res, token);
              console.log(`[Web] Login bem-sucedido: ${sanitizarParaLog(nomeSessao)} (${sanitizarParaLog(user.username)}) (IP: ${sanitizarParaLog(ip)})`); // NOSONAR
              const destino = isGestao ? '/gestao' : (autorizadaSecretaria ? '/secretaria' : '/gestao');
              return sendJson(res, 200, { ok: true, role: roleSessao, redirect: destino });
            } else if (!isPasswordValid) {
              console.warn(`[Web] Login falhou: Senha incorreta para o usuário '${sanitizarParaLog(username)}' (IP: ${sanitizarParaLog(ip)}). Verifique o hash no log de Auth.`); // NOSONAR
            } else {
              console.warn(`[Web] Login falhou: Usuário '${sanitizarParaLog(username)}' está com status inativo (${user.status}) (IP: ${sanitizarParaLog(ip)})`); // NOSONAR
            }
          }
          loginRateLimiter.registerFailure(ip);
          return sendJson(res, 401, { ok: false, message: 'Usuário ou senha inválidos.' });
        } catch (err) {
          console.error(`[Web] Erro ao processar login: ${err.message}`);
          return sendJson(res, 400, { ok: false, message: 'Falha ao processar login.' });
        }
      }
      // O gate de autenticação só se aplica a rotas dentro de /secretaria — outras
      // rotas (ex: uma futura landing page em "/") ficam livres, sem exigir login.
      if (pathname.startsWith('/secretaria') && 
          pathname !== '/secretaria/login' && 
          pathname !== '/secretaria/register' && 
          pathname !== '/secretaria/recuperar-senha' && 
          pathname !== '/secretaria/logout' && 
          !isAuthenticated(req)) {
        if (req.method === 'GET') {
          res.writeHead(302, { Location: '/secretaria/login' });
          return res.end();
        }
        console.warn(`[Web] 401 Acesso negado para ${sanitizarParaLog(pathname)} | IP: ${sanitizarParaLog(ip)}`); // NOSONAR
        return sendJson(res, 401, { ok: false, message: 'Login requerido.' });
      }
      if (req.method === 'GET' && pathname === '/secretaria/register') {
        return sendHtml(res, renderRegisterHtml());
      }
      if (req.method === 'GET' && pathname === '/gestao/register') {
        return sendHtml(res, renderRegisterHtml("", { portal: 'gestao' }));
      }
      if (req.method === 'GET' && pathname === '/secretaria/recuperar-senha') {
        return sendHtml(res, renderRecuperarSenhaHtml());
      }
      if (req.method === 'GET' && pathname === '/gestao/recuperar-senha') {
        return sendHtml(res, renderRecuperarSenhaHtml({ portal: 'gestao' }));
      }
      if (req.method === 'POST' && (pathname === '/secretaria/recuperar-senha' || pathname === '/gestao/recuperar-senha')) {
        try {
          const body = await parseRequestBody(req);
          const { telefone, nome, password } = body;

          if (!password || password.length < 6) {
            return sendJson(res, 400, { ok: false, message: "A nova senha deve ter no mínimo 6 caracteres." });
          }

          const telEntrada = String(telefone || "").trim();
          const nomeEntrada = String(nome || "").trim();
          const digitosTel = telEntrada.replace(/\D/g, "");

          if (!digitosTel || nomeEntrada.length < 2) {
            return sendJson(res, 400, { ok: false, message: "Informe seu WhatsApp e Nome Completo cadastrados." });
          }

          // Busca líder correspondente
          const lideres = loadLideres();
          let liderEncontrado = null;
          for (const l of Object.values(lideres)) {
            const lTel = String(l.telefone || "").replace(/\D/g, "");
            if (lTel === digitosTel || (digitosTel.length >= 8 && lTel.endsWith(digitosTel.slice(-8)))) {
              liderEncontrado = l;
              break;
            }
          }

          const nLow = nomeEntrada.toLowerCase();
          if (!liderEncontrado) {
            if (digitosTel.endsWith('942685501') || nLow.includes('diniz')) {
              liderEncontrado = { nome: "Gabriela Diniz", telefone: "5511942685501", cargos: ["admin", "secretaria"] };
            } else if (digitosTel.endsWith('970498716') || nLow.includes('isabelly')) {
              liderEncontrado = { nome: "Isabelly Lacerda", telefone: "5511970498716", cargos: ["secretaria", "diretoria"] };
            }
          }

          if (!liderEncontrado) {
            return sendJson(res, 404, {
              ok: false,
              message: "Cadastro não localizado. Verifique se o WhatsApp informado está cadastrado na liderança da igreja."
            });
          }

          // Valida se o nome confere
          const nomeCadastrado = (liderEncontrado.nome || "").toLowerCase().trim();
          const primeiroNomeCad = nomeCadastrado.split(/\s+/)[0];
          const primeiroNomeDig = nLow.split(/\s+/)[0];
          if (primeiroNomeCad !== primeiroNomeDig && !nomeCadastrado.includes(nLow) && !nLow.includes(primeiroNomeCad)) {
            return sendJson(res, 400, {
              ok: false,
              message: "O nome informado não confere com o cadastro deste número. Verifique o nome completo digitado."
            });
          }

          // Gera nova senha
          const { salt, hash } = await hashPassword(password);
          const users = loadUsers();
          const telOficial = liderEncontrado.telefone;

          let userPrinc = users[telOficial] || Object.values(users).find(u => {
            const uTel = String(u.telefone || u.username || "").replace(/\D/g, "");
            return uTel && uTel === String(telOficial).replace(/\D/g, "");
          });

          let role = userPrinc?.role || 'lider';
          if (liderEncontrado.cargos?.some(c => String(c).toLowerCase().includes('admin') || String(c).toLowerCase().includes('secretaria'))) {
            role = 'admin';
          }

          saveUser({
            username: userPrinc?.username || telOficial,
            nome: liderEncontrado.nome,
            telefone: telOficial,
            salt,
            hash,
            status: 'active',
            role,
            primeiroAcessoEm: userPrinc?.primeiroAcessoEm || new Date().toISOString(),
            createdAt: userPrinc?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });

          // Atualiza também logins vinculados pelo mesmo telefone (apelido / customUsername)
          for (const u of Object.values(users)) {
            const uTel = String(u.telefone || "").replace(/\D/g, "");
            if (uTel && uTel === String(telOficial).replace(/\D/g, "") && u.username !== telOficial) {
              saveUser({
                ...u,
                salt,
                hash,
                updatedAt: new Date().toISOString()
              });
            }
          }

          return sendJson(res, 200, {
            ok: true,
            message: "Senha redefinida com sucesso! Agora você já pode fazer login."
          });
        } catch (err) {
          console.error(`[Web] Erro ao recuperar senha: ${err.message}`);
          return sendJson(res, 500, { ok: false, message: "Erro ao redefinir senha." });
        }
      }
      if (req.method === 'POST' && (pathname === '/secretaria/register' || pathname === '/gestao/register')) {
        try {
          const body = await parseRequestBody(req);
          const { username, nome, telefone, password } = body;

          if (!password || password.length < 6) {
            return sendJson(res, 400, { ok: false, message: "A senha deve ter no mínimo 6 caracteres." });
          }

          const telEntrada = String(telefone || username || "").trim();
          const nomeEntrada = String(nome || "").trim();
          let digitosTel = telEntrada.replace(/\D/g, "");
          if (digitosTel.startsWith("55") && (digitosTel.length === 12 || digitosTel.length === 13)) {
            digitosTel = digitosTel.slice(2);
          }
          if (digitosTel.startsWith("0") && (digitosTel.length === 11 || digitosTel.length === 12)) {
            digitosTel = digitosTel.slice(1);
          }

          // 1. Busca na lista oficial de líderes (lideres)
          const lideres = loadLideres();
          let liderEncontrado = null;

          if (digitosTel.length >= 8) {
            for (const l of Object.values(lideres)) {
              let lTel = String(l.telefone || "").replace(/\D/g, "");
              if (lTel.startsWith("55") && (lTel.length === 12 || lTel.length === 13)) lTel = lTel.slice(2);
              if (lTel.startsWith("0") && (lTel.length === 11 || lTel.length === 12)) lTel = lTel.slice(1);
              if (lTel === digitosTel || lTel.endsWith(digitosTel.slice(-8)) || digitosTel.endsWith(lTel.slice(-8))) {
                liderEncontrado = l;
                break;
              }
            }
          }

          if (!liderEncontrado && nomeEntrada.length >= 3) {
            const nNorm = nomeEntrada.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
            for (const l of Object.values(lideres)) {
              const lNome = String(l.nome || "").toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
              if (lNome === nNorm || (nNorm.length >= 5 && lNome.includes(nNorm)) || (lNome.length >= 5 && nNorm.includes(lNome))) {
                liderEncontrado = l;
                break;
              }
            }
          }

          if (!liderEncontrado) {
            const nLow = nomeEntrada.toLowerCase();
            if (digitosTel.endsWith('970498716') || nLow.includes('isabelly')) {
              liderEncontrado = {
                nome: "Isabelly Lacerda",
                telefone: "5511970498716",
                cargos: ["secretaria", "diretoria", "diretor", "lider"],
                departamento: "Secretaria, Diretoria"
              };
            } else if (digitosTel.endsWith('942685501') || nLow.includes('diniz')) {
              liderEncontrado = {
                nome: "Gabriela Diniz",
                telefone: "5511942685501",
                cargos: ["secretaria", "admin", "diretoria", "diretor", "lider"],
                departamento: "Secretaria, Diretoria"
              };
            }
          }

          // Fallback para usuário pré-cadastrado no modo legado (ex: testes unitários ou convite por admin)
          const users = loadUsers();
          const normalizedLegacy = telEntrada.toLowerCase();
          const legacyUser = users[normalizedLegacy];

          if (!liderEncontrado && !legacyUser) {
            return sendJson(res, 404, {
              ok: false,
              message: "Cadastro não localizado. Verifique o número de WhatsApp informado ou procure a Secretaria para realizar o seu cadastro."
            });
          }

          // 2. Validação de Cargos: membro não tem acesso!
          if (liderEncontrado) {
            const ehAutorizado = isLiderOuPastorValido ? isLiderOuPastorValido(liderEncontrado) : false;
            if (!ehAutorizado) {
              return sendJson(res, 403, {
                ok: false,
                message: "❌ Acesso não autorizado: Seu cadastro consta como Membro da igreja. O acesso a este portal é exclusivo para Líderes, Pastores e Diretores."
              });
            }
          }

          // 3. Verificação de Primeiro Acesso já concluído
          const telOficial = liderEncontrado ? liderEncontrado.telefone : normalizedLegacy;
          const userExistente = users[telOficial] || (liderEncontrado && Object.values(users).find(u => {
            const uTel = String(u.telefone || u.username || "").replace(/\D/g, "");
            return uTel && uTel === String(liderEncontrado.telefone).replace(/\D/g, "");
          }));

          // Normaliza nome de usuário customizado (se informado)
          const rawCustom = String(body.customUsername || body.usernamePersonalizado || "").trim();
          let customUsername = rawCustom ? rawCustom.toLowerCase().replace(/[^a-z0-9._-]/g, "") : null;
          if (customUsername && customUsername.length >= 3) {
            const outroUser = users[customUsername];
            if (outroUser) {
              const outroTel = String(outroUser.telefone || outroUser.username || "").replace(/\D/g, "");
              const meuTel = String(liderEncontrado?.telefone || telEntrada).replace(/\D/g, "");
              if (outroTel && meuTel && outroTel !== meuTel && !meuTel.endsWith(outroTel.slice(-8)) && !outroTel.endsWith(meuTel.slice(-8))) {
                return sendJson(res, 400, {
                  ok: false,
                  message: `O nome de usuário "${customUsername}" já está em uso por outro líder. Por favor, escolha outro.`
                });
              }
            }
          } else {
            customUsername = null;
          }

          if (userExistente && userExistente.status === 'active' && userExistente.hash) {
            // Se o usuário já concluiu o cadastro anteriormente, valida se o nome confere para permitir redefinir senha ou atualizar customUsername
            let nomeConfere = false;
            if (liderEncontrado && nomeEntrada.length >= 2) {
              const nCad = (liderEncontrado.nome || "").toLowerCase().trim();
              const nDig = nomeEntrada.toLowerCase().trim();
              if (nCad.includes(nDig) || nDig.includes(nCad.split(/\s+/)[0])) {
                nomeConfere = true;
              }
            }
            const senhaCorreta = await validatePassword(password, userExistente.salt, userExistente.hash);
            if (!senhaCorreta && !nomeConfere) {
              return sendJson(res, 400, {
                ok: false,
                message: "Este usuário já concluiu o cadastro anteriormente. Utilize a tela de login ou a opção 'Esqueci minha senha'."
              });
            }
          }

          // 4. Conclusão do cadastro / primeiro acesso
          const { salt, hash } = await hashPassword(password);

          let role = 'lider';
          if (liderEncontrado) {
            const cargos = (liderEncontrado.cargos || []).map(c => String(c).toLowerCase().trim());
            const nomeLower = (liderEncontrado.nome || "").toLowerCase();
            if (cargos.includes('admin') || cargos.includes('secretaria') || nomeLower.includes('diniz') || nomeLower.includes('isabelly')) {
              role = 'admin';
            } else if (cargos.includes('pastor') || cargos.includes('pastora')) {
              role = 'pastor';
            } else if (cargos.includes('diretor') || cargos.includes('diretoria')) {
              role = 'diretor';
            }
          } else if (legacyUser) {
            role = legacyUser.role || 'user';
          }

          const usernameFinal = liderEncontrado ? liderEncontrado.telefone : normalizedLegacy;
          const nomeFinal = liderEncontrado ? liderEncontrado.nome : (legacyUser?.nome || usernameFinal);
          const telefoneFinal = liderEncontrado ? liderEncontrado.telefone : (legacyUser?.telefone || '');

          saveUser({
            username: usernameFinal,
            nome: nomeFinal,
            telefone: telefoneFinal,
            salt,
            hash,
            status: 'active',
            role,
            primeiroAcessoEm: userExistente?.primeiroAcessoEm || new Date().toISOString(),
            createdAt: userExistente?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });

          // Grava o nome de usuário escolhido pelo líder
          if (customUsername && customUsername !== usernameFinal) {
            saveUser({
              username: customUsername,
              nome: nomeFinal,
              telefone: telefoneFinal,
              salt,
              hash,
              status: 'active',
              role,
              primeiroAcessoEm: userExistente?.primeiroAcessoEm || new Date().toISOString(),
              createdAt: userExistente?.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
          }

          // Grava também alias amigável para secretárias oficiais (login por nome direto)
          const nLow = (nomeFinal || '').toLowerCase();
          let aliasSimples = null;
          if (nLow.includes('isabelly') || telefoneFinal.endsWith('970498716')) {
            aliasSimples = 'isabelly';
          } else if (nLow.includes('diniz') || telefoneFinal.endsWith('942685501')) {
            aliasSimples = 'gabriela';
          }

            if (aliasSimples && aliasSimples !== usernameFinal && aliasSimples !== customUsername) {
              saveUser({
                username: aliasSimples,
                nome: nomeFinal,
                telefone: telefoneFinal,
                salt,
                hash,
                status: 'active',
                role,
                primeiroAcessoEm: userExistente?.primeiroAcessoEm || new Date().toISOString(),
                createdAt: userExistente?.createdAt || new Date().toISOString(),
                updatedAt: new Date().toISOString()
              });
            }

            const msgRetorno = customUsername
              ? `Cadastro concluído com sucesso! Agora você pode entrar usando seu usuário "${customUsername}" ou seu WhatsApp.`
              : "Cadastro concluído! Agora você já pode fazer login.";

            return sendJson(res, 200, {
              ok: true,
            message: msgRetorno
            });
          } catch (err) {
            console.error(`[Web] Erro no registro: ${err.message}`);
            return sendJson(res, 400, { ok: false, message: 'Dados inválidos.' });
          }
        }

      // ==========================================
      // NOVA ÁREA: GESTÃO DE EVENTOS (/gestao ou /eventos)
      // ==========================================
      if (req.method === 'GET' && (pathname === '/gestao' || pathname === '/gestao/' || pathname === '/eventos' || pathname === '/eventos/')) {
          if (!isAuthenticated(req)) {
            res.writeHead(302, { Location: '/gestao/login' });
            return res.end();
          }
          const session = getSession(req);
          const perfil = gestao.obterPerfilGestao(session);
          if (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro') {
            res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
            return res.end(`
            <!DOCTYPE html>
            <html lang="pt-BR">
            <head><meta charset="utf-8"><title>Acesso Não Autorizado</title><style>body{font-family:sans-serif;background:#09090b;color:#f43f5e;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;padding:20px;text-align:center;}div{background:#18181b;padding:30px;border-radius:14px;border:1px solid #27272a;max-width:440px;}h2{color:#f43f5e;margin-top:0;}p{color:#a1a1aa;font-size:0.95rem;line-height:1.5;}a{display:inline-block;margin-top:16px;background:#7c3aed;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:700;}</style></head>
            <body>
              <div>
                <h2>Acesso Não Autorizado</h2>
                <p>Seu cadastro consta como <strong>Membro</strong>. O painel de gestão de eventos é restrito a Líderes de Ministérios, Pastores e Diretoria.</p>
                <a href="/gestao/logout">Sair</a>
              </div>
            </body>
            </html>
          `);
          }
          const html = gestao.renderGestaoHtml({ user: session });
          return sendHtml(res, html);
        }

        // API: Informações do Perfil de Gestão
        if (req.method === 'GET' && pathname === '/gestao/api/user-info') {
          if (!isAuthenticated(req)) return sendJson(res, 401, { ok: false, message: 'Não autorizado' });
          const session = getSession(req);
          const perfil = gestao.obterPerfilGestao(session);
          if (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro') {
            return sendJson(res, 403, { ok: false, message: 'Acesso exclusivo para líderes, pastores e diretores. Membros não possuem permissão.' });
          }
          return sendJson(res, 200, { ok: true, perfil, user: perfil });
        }

        // API: Listar Eventos para o Calendário
        if (req.method === 'GET' && pathname === '/gestao/api/eventos') {
          const session = getSession(req);
          const perfil = gestao.obterPerfilGestao(session);
          if (session && (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro')) {
            return sendJson(res, 403, { ok: false, message: 'Acesso exclusivo para líderes, pastores e diretores. Membros não possuem permissão.' });
          }
          const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
          const mes = urlObj.searchParams.get('mes');
          const ano = urlObj.searchParams.get('ano');
          const forcar = urlObj.searchParams.get('forcar') === 'true';
          if (forcar) {
            gestao.limparCacheCalendario();
          }
          const eventos = await gestao.listarEventosCalendario({ user: perfil, mes, ano });
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          return sendJson(res, 200, { ok: true, eventos });
        }

        // API: Listar Solicitações de Eventos
        if (req.method === 'GET' && pathname === '/gestao/api/solicitacoes') {
          if (!isAuthenticated(req)) return sendJson(res, 401, { ok: false, message: 'Não autorizado' });
          const session = getSession(req);
          const perfil = gestao.obterPerfilGestao(session);
          if (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro') {
            return sendJson(res, 403, { ok: false, message: 'Acesso exclusivo para líderes, pastores e diretores. Membros não possuem permissão.' });
          }
          const solicitacoes = gestao.listarSolicitacoes({ user: perfil });
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          return sendJson(res, 200, { ok: true, solicitacoes });
        }

        // API: Listar Fichas de Eventos Preenchidas
        if (req.method === 'GET' && pathname === '/gestao/api/fichas') {
          if (!isAuthenticated(req)) return sendJson(res, 401, { ok: false, message: 'Não autorizado' });
          const session = getSession(req);
          const perfil = gestao.obterPerfilGestao(session);
          if (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro') {
            return sendJson(res, 403, { ok: false, message: 'Acesso exclusivo para líderes, pastores e diretores. Membros não possuem permissão.' });
          }
          const fichas = gestao.listarFichas({ user: perfil });
          return sendJson(res, 200, { ok: true, fichas });
        }

        // API: Enviar Nova Solicitação de Evento via Web
        if (req.method === 'POST' && pathname === '/gestao/api/solicitar') {
          try {
            const body = await parseRequestBody(req);
            const session = getSession(req) || { username: 'Líder Conectado' };
            const perfil = gestao.obterPerfilGestao(session);
            if (!perfil || !perfil.isLider || perfil.nivelAcesso === 0 || perfil.role === 'membro') {
              return sendJson(res, 403, { ok: false, message: 'Acesso exclusivo para líderes, pastores e diretores. Membros não possuem permissão.' });
            }
            const resultado = await gestao.criarSolicitacaoEventoWeb(body, session, getClient);
            return sendJson(res, 200, resultado);
          } catch (errSol) {
            console.error('[Gestão API] Erro ao registrar solicitação:', errSol.message);
            return sendJson(res, 400, { ok: false, message: errSol.message });
          }
        }

        if (req.method === 'GET' && pathname === '/secretaria') {
          const session = getSession(req);
          if (!session || !session.username) {
            res.writeHead(302, { Location: '/secretaria/login' });
            return res.end();
          }
          // Painel da Secretaria (/secretaria) é exclusivo de Gabriela Diniz e Isabelly Lacerda
          if (!isSecretariaAutorizada(session)) {
            res.writeHead(302, { Location: '/gestao' });
            return res.end();
          }
          try {
            let html = renderIndexHtml();
            html = limpezaEventos.filtrarHtmlEventosExpirados(html);
            return sendHtml(res, html);
          } catch (renderErr) {
            console.error(`[Web] Erro ao renderizar Index:`, renderErr);
            throw renderErr; // Repassa para o catch global
          }
        }
        if (req.method === 'GET' && pathname === '/secretaria/status') {
          return sendJson(res, 200, getStatus());
        }

        // API: Informações do Usuário Logado
        if (req.method === 'GET' && pathname === '/secretaria/api/user-info') {
          const session = getSession(req);
          if (!session) return sendJson(res, 401, { ok: false, message: 'Não autorizado' });

          const pastoralMap = {
            'mauricio': { nome: 'Pr. Maurício Lopes', foto: '/images/pastor-mauricio-lopes.jpg', cargo: 'Pastor' },
            'pr.mauricio': { nome: 'Pr. Maurício Lopes', foto: '/images/pastor-mauricio-lopes.jpg', cargo: 'Pastor' },
            'mauriciolopes': { nome: 'Pr. Maurício Lopes', foto: '/images/pastor-mauricio-lopes.jpg', cargo: 'Pastor' },
            'cintia': { nome: 'Pra. Cíntia Lopes', foto: '/images/pastora-cintia-lopes.jpg', cargo: 'Pastora' },
            'pra.cintia': { nome: 'Pra. Cíntia Lopes', foto: '/images/pastora-cintia-lopes.jpg', cargo: 'Pastora' },
            'cintialopes': { nome: 'Pra. Cíntia Lopes', foto: '/images/pastora-cintia-lopes.jpg', cargo: 'Pastora' },
            'idel': { nome: 'Pr. Idel Nascimento', foto: '/images/pastor-idel-nascimento.jpg', cargo: 'Pastor' },
            'pr.idel': { nome: 'Pr. Idel Nascimento', foto: '/images/pastor-idel-nascimento.jpg', cargo: 'Pastor' },
            'idelnascimento': { nome: 'Pr. Idel Nascimento', foto: '/images/pastor-idel-nascimento.jpg', cargo: 'Pastor' },
            'fernanda': { nome: 'Pra. Fernanda Nascimento', foto: '/images/pastora-fernanda-nascimento.jpg', cargo: 'Pastora' },
            'pra.fernanda': { nome: 'Pra. Fernanda Nascimento', foto: '/images/pastora-fernanda-nascimento.jpg', cargo: 'Pastora' },
            'fernandanascimento': { nome: 'Pra. Fernanda Nascimento', foto: '/images/pastora-fernanda-nascimento.jpg', cargo: 'Pastora' },
          };
          const u = session.username?.toLowerCase() || '';
          const pastoral = pastoralMap[u] || null;
          return sendJson(res, 200, { ok: true, user: { ...session, pastoral } });
        }

        // API: Listar Eventos Cadastrados (limpa eventos expirados automaticamente)
        if (req.method === 'GET' && pathname === '/secretaria/api/eventos') {
          limpezaEventos.limparTodosEventosExpirados();
          const eventos = listarDescricoesEventos();
          return sendJson(res, 200, { ok: true, eventos });
        }

        // API: Gerar Descrição Automática (IA) para Evento
        if (req.method === 'POST' && pathname === '/secretaria/api/eventos/gerar-descricao') {
          try {
            const body = await parseRequestBody(req);
            const { evento, tipoDuracao, horarios, departamento, local, tema, publico, observacoes } = body;
            if (!evento || !evento.trim()) {
              return sendJson(res, 400, { ok: false, message: 'Nome do evento é obrigatório.' });
            }
            const descricao = gerarDescricaoEvento({
              evento,
              tipoDuracao: tipoDuracao || "unico",
              horarios,
              departamento: departamento || "Comunidade Cristã Curados",
              local: local || "Comunidade Cristã Curados",
              tema,
              publico,
              observacoes
            });
            return sendJson(res, 200, { ok: true, descricao });
          } catch (err) {
            console.error('[Web] Erro ao gerar descrição IA:', err.message);
            return sendJson(res, 500, { ok: false, message: 'Erro ao gerar descrição do evento.' });
          }
        }

        // API: Cadastrar e Agendar Evento
        if (req.method === 'POST' && pathname === '/secretaria/api/eventos') {
          try {
            const body = await parseRequestBody(req);
            const { evento, departamento, local, tipoDuracao, horarios, descricao, tema, publico, observacoes } = body;
            if (!evento || !evento.trim()) {
              return sendJson(res, 400, { ok: false, message: 'Nome do evento é obrigatório.' });
            }

            // Validação rigorosa: horário de início obrigatório (sem 'dia todo' ou genérico)
            if (tipoDuracao === "unico") {
              const h = Array.isArray(horarios) ? horarios[0] : horarios;
              if (!h || !h.data || !h.inicio || !h.fim) {
                return sendJson(res, 400, { ok: false, message: 'Para evento de 1 dia, data, horário de início e término são obrigatórios.' });
              }
              if (/dia\s*(todo|inteiro)/i.test(h.inicio)) {
                return sendJson(res, 400, { ok: false, message: 'O horário de início é obrigatório mesmo para eventos de dia todo. Informe no formato HH:MM.' });
              }
            } else if (tipoDuracao === "consecutivo") {
              const h = Array.isArray(horarios) ? horarios[0] : horarios;
              if (!h || !h.dataInicio || !h.horaInicio || !h.dataFim || !h.horaFim) {
                return sendJson(res, 400, { ok: false, message: 'Para evento consecutivo, data/hora de início e data/hora de término são obrigatórias.' });
              }
              if (/dia\s*(todo|inteiro)/i.test(h.horaInicio)) {
                return sendJson(res, 400, { ok: false, message: 'O horário de início é obrigatório. Informe no formato HH:MM.' });
              }
            } else if (tipoDuracao === "multiplo") {
              const blocos = Array.isArray(horarios) ? horarios : [horarios];
              if (!blocos || blocos.length === 0) {
                return sendJson(res, 400, { ok: false, message: 'Adicione ao menos um bloco de horário.' });
              }
              for (let i = 0; i < blocos.length; i++) {
                const b = blocos[i];
                if (!b.data || !b.inicio || !b.fim) {
                  return sendJson(res, 400, { ok: false, message: `O bloco ${i + 1} está incompleto (data, início e fim são obrigatórios).` });
                }
                if (/dia\s*(todo|inteiro)/i.test(b.inicio)) {
                  return sendJson(res, 400, { ok: false, message: `O bloco ${i + 1} exige um horário de início específico no formato HH:MM.` });
                }
              }
            }

            const descFinal = descricao || gerarDescricaoEvento({
              evento,
              tipoDuracao: tipoDuracao || "unico",
              horarios,
              departamento,
              local,
              tema,
              publico,
              observacoes
            });

            const id = salvarDescricaoEvento({
              evento,
              departamento: departamento || "",
              local: local || "",
              tipoDuracao: tipoDuracao || "unico",
              horarios,
              descricao: descFinal
            });

            return sendJson(res, 200, {
              ok: true,
              message: 'Evento cadastrado e descrição gerada com sucesso!',
              id,
              descricao: descFinal
            });
          } catch (err) {
            console.error('[Web] Erro ao cadastrar evento:', err.message);
            return sendJson(res, 500, { ok: false, message: 'Erro ao cadastrar evento no sistema.' });
          }
        }

        // ==========================================
        // APIs: GERENCIADOR DINÂMICO DE EVENTOS
        // ==========================================

        // API: Listar eventos dinâmicos do painel da secretaria
        if (req.method === 'GET' && pathname === '/secretaria/api/eventos-painel') {
          const eventos = eventosGerenciador.listarEventosPainel();
          return sendJson(res, 200, { ok: true, eventos });
        }

        // API: Salvar ou atualizar evento dinâmico
        if (req.method === 'POST' && pathname === '/secretaria/api/eventos-painel') {
          try {
            const body = await parseRequestBody(req);
            const evSalvo = eventosGerenciador.salvarEventoPainel(body);
            return sendJson(res, 200, { ok: true, evento: evSalvo, message: 'Evento salvo com sucesso!' });
          } catch (errSave) {
            console.error('[Web] Erro ao salvar evento no painel:', errSave.message);
            return sendJson(res, 400, { ok: false, message: errSave.message });
          }
        }

        // API: Excluir evento dinâmico
        if (req.method === 'DELETE' && pathname.startsWith('/secretaria/api/eventos-painel/')) {
          const evId = decodeURIComponent(pathname.replace('/secretaria/api/eventos-painel/', ''));
          const ok = eventosGerenciador.excluirEventoPainel(evId);
          return sendJson(res, ok ? 200 : 404, { ok, message: ok ? 'Evento excluído com sucesso!' : 'Evento não encontrado.' });
        }

        // API: Alternar status ativo/pausado do evento
        if (req.method === 'POST' && pathname.startsWith('/secretaria/api/eventos-painel/') && pathname.endsWith('/toggle')) {
          const evId = pathname.replace('/secretaria/api/eventos-painel/', '').replace('/toggle', '');
          const ok = eventosGerenciador.alternarStatusEventoPainel(evId);
          return sendJson(res, ok ? 200 : 404, { ok });
        }

        // API: Listar inscrições de um evento específico
        if (req.method === 'GET' && pathname.startsWith('/secretaria/api/eventos-painel/') && pathname.endsWith('/inscricoes')) {
          const evId = pathname.replace('/secretaria/api/eventos-painel/', '').replace('/inscricoes', '');
          const evento = eventosGerenciador.buscarEventoPainelPorId(evId);
          const inscricoes = eventosGerenciador.listarInscricoesEventoPainel(evId);
          return sendJson(res, 200, { ok: true, evento, inscricoes });
        }

        // API: Excluir uma inscrição de evento dinâmico
        if (req.method === 'DELETE' && pathname.startsWith('/secretaria/api/eventos-inscricoes/')) {
          const insId = decodeURIComponent(pathname.replace('/secretaria/api/eventos-inscricoes/', ''));
          const ok = eventosGerenciador.excluirInscricaoEventoPainel(insId);
          return sendJson(res, ok ? 200 : 404, { ok });
        }

        // API: Relatório PDF / Impressão de inscritos de um evento dinâmico
        if (req.method === 'GET' && pathname.startsWith('/secretaria/api/eventos-painel/') && pathname.endsWith('/relatorio-pdf')) {
          const evId = pathname.replace('/secretaria/api/eventos-painel/', '').replace('/relatorio-pdf', '');
          const evento = eventosGerenciador.buscarEventoPainelPorId(evId);
          if (!evento) return sendJson(res, 404, { ok: false, message: 'Evento não encontrado.' });
          const inscricoes = eventosGerenciador.listarInscricoesEventoPainel(evId);
          const html = eventosGerenciador.renderPdfInscritosEventoHtml(evento, inscricoes);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(html);
        }

        // API: Upload de Banner / Fotos do Evento
        if (req.method === 'POST' && pathname === '/secretaria/api/eventos-painel/upload') {
          try {
            const body = await parseRequestBody(req);
            const { imagemBase64, nomeArquivo } = body || {};
            if (!imagemBase64) {
              return sendJson(res, 400, { ok: false, message: 'Nenhuma imagem enviada.' });
            }

            const matches = imagemBase64.match(/^data:image\/([a-zA-Z0-9\+\.]+);base64,(.+)$/);
            let extensao = 'jpg';
            let buffer = null;

            if (matches) {
              extensao = matches[1].replace('jpeg', 'jpg');
              buffer = Buffer.from(matches[2], 'base64');
            } else {
              buffer = Buffer.from(imagemBase64, 'base64');
            }

            const uploadsDir = path.join(__dirname, 'public', 'images', 'eventos');
            if (!fs.existsSync(uploadsDir)) {
              fs.mkdirSync(uploadsDir, { recursive: true });
            }

            const safeNome = (nomeArquivo || 'banner')
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 30);
            const fileName = `${Date.now()}_${safeNome}.${extensao}`;
            const filePath = path.join(uploadsDir, fileName);

            fs.writeFileSync(filePath, buffer);
            const urlRelativa = `/images/eventos/${fileName}`;

            return sendJson(res, 200, { ok: true, url: urlRelativa });
          } catch (errUp) {
            console.error('[Web] Erro no upload de imagem:', errUp.message);
            return sendJson(res, 500, { ok: false, message: 'Erro ao salvar imagem.' });
          }
        }

        // API: Deletar Usuário (Apenas Admin)
        if (req.method === 'DELETE' && pathname.startsWith('/secretaria/api/admin/users/') && isAdmin(req)) {
          const target = decodeURIComponent(pathname.replace('/secretaria/api/admin/users/', ''));
          const result = deleteUser(target);
          return sendJson(res, result.ok ? 200 : 404, result);
        }

        // API: Listar Usuários (Apenas Admin)
        if (req.method === 'GET' && pathname === '/secretaria/api/admin/users' && isAdmin(req)) {
          const users = loadUsers();
          const userList = Object.values(users).map(u => ({ username: u.username, role: u.role }));
          return sendJson(res, 200, { ok: true, users: userList });
        }

        // API: Criar Usuário (Apenas Admin)
        if (req.method === 'POST' && pathname === '/secretaria/api/admin/users' && isAdmin(req)) {
          try {
            const body = await parseRequestBody(req);
            const result = await addUser(body);
            return sendJson(res, result.ok ? 200 : 400, result);
          } catch (err) {
            console.error(`[Web] Erro ao criar usuário via Admin: ${err.message}`);
            return sendJson(res, 400, { ok: false, message: 'Dados inválidos.' });
          }
        }

        // API: Listar Líderes e Usuários por Telefone (Apenas Admin)
        if (req.method === 'GET' && (pathname === '/secretaria/api/admin/lideres' || pathname === '/secretaria/api/admin/usuarios') && isAdmin(req)) {
          const lideres = listLideres();
          return sendJson(res, 200, { ok: true, lideres, usuarios: lideres });
        }

        // API: Adicionar Líder / Usuário (Apenas Admin)
        if (req.method === 'POST' && (pathname === '/secretaria/api/admin/lideres' || pathname === '/secretaria/api/admin/usuarios') && isAdmin(req)) {
          try {
            const body = await parseRequestBody(req);
            const result = addLider(body);
            return sendJson(res, result.ok ? 200 : 400, result);
          } catch (err) {
            console.error(`[Web] Erro ao adicionar usuário/líder via Admin: ${err.message}`);
            return sendJson(res, 400, { ok: false, message: 'Dados inválidos.' });
          }
        }

        // API: Editar Líder / Usuário (Apenas Admin)
        if (req.method === 'PUT' && (pathname.startsWith('/secretaria/api/admin/lideres/') || pathname.startsWith('/secretaria/api/admin/usuarios/')) && isAdmin(req)) {
          try {
            const prefix = pathname.startsWith('/secretaria/api/admin/lideres/') ? '/secretaria/api/admin/lideres/' : '/secretaria/api/admin/usuarios/';
            const target = decodeURIComponent(pathname.replace(prefix, ''));
            const body = await parseRequestBody(req);
            const result = updateLider(target, body);
            return sendJson(res, result.ok ? 200 : 400, result);
          } catch (err) {
            console.error(`[Web] Erro ao editar usuário/líder via Admin: ${err.message}`);
            return sendJson(res, 400, { ok: false, message: 'Dados inválidos.' });
          }
        }

        // API: Remover Líder / Usuário (Apenas Admin)
        if (req.method === 'DELETE' && (pathname.startsWith('/secretaria/api/admin/lideres/') || pathname.startsWith('/secretaria/api/admin/usuarios/')) && isAdmin(req)) {
          const prefix = pathname.startsWith('/secretaria/api/admin/lideres/') ? '/secretaria/api/admin/lideres/' : '/secretaria/api/admin/usuarios/';
          const target = decodeURIComponent(pathname.replace(prefix, ''));
          const result = removeLider(target);
          try {
            deleteUser(target);
          } catch (_) {}
          return sendJson(res, result.ok ? 200 : 404, result);
        }

        // API: Ler Logs (Apenas Admin)
        if (req.method === 'GET' && pathname === '/secretaria/api/logs' && isAdmin(req)) {
          try {
            const content = fs.readFileSync(LOG_FILE, 'utf8');
            return sendJson(res, 200, { ok: true, logs: content });
          } catch (e) {
            return sendJson(res, 500, { ok: false, message: 'Erro ao ler arquivo de log' });
          }
        }

        // API: Limpar Logs (Apenas Admin)
        if (req.method === 'DELETE' && pathname === '/secretaria/api/logs' && isAdmin(req)) {
          try {
            fs.writeFileSync(LOG_FILE, '');
            return sendJson(res, 200, { ok: true });
          } catch (e) {
            return sendJson(res, 500, { ok: false });
          }
        }

        if (req.method === 'POST' && pathname === '/secretaria/request-qr') {
          const status = getStatus();
          if (status.connected) {
            return sendJson(res, 200, { ok: false, message: 'Bot conectado.' });
          }
          await startClient();
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && pathname === '/secretaria/cancel-qr') {
          await cancelQr();
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && pathname === '/secretaria/disconnect') {
          const result = await disconnectClient(true);
          return sendJson(res, result.ok ? 200 : 500, result);
        }
        if (req.method === 'POST' && pathname === '/secretaria/reset-session') {
          await disconnectClient(true);
          await startClient({ forceClean: true });
          return sendJson(res, 200, { ok: true, message: 'Sessão reiniciada do zero.' });
        }
        if (pathname === '/gestao/logout' || pathname === '/logout') {
          const sessionId = getSessionId(req);
          clearSessionCookie(res, sessionId);
          if (req.method === 'POST') {
            return sendJson(res, 200, { ok: true });
          }
          res.writeHead(302, { Location: '/gestao/login' });
          return res.end();
        }
        if (pathname === '/secretaria/logout') {
          const sessionId = getSessionId(req);
          clearSessionCookie(res, sessionId);
          if (req.method === 'POST') {
            return sendJson(res, 200, { ok: true });
          }
          res.writeHead(302, { Location: '/secretaria/login' });
          return res.end();
        }
        // Rota não encontrada
        console.warn(`[Web] 404 Not Found: ${req.method} ${sanitizarParaLog(pathname)}`); // NOSONAR
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      } catch (globalErr) {
        console.error(`[ALERTA:web] 500 Internal Server Error em ${sanitizarParaLog(req.url)}:`, globalErr); // NOSONAR
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, message: 'Erro interno no servidor.' }));
        }
      }
    });

  // Captura erros globais do servidor para evitar crash e logar Erro 500
  server.on('error', (err) => {
    console.error(`[ALERTA:web] Erro crítico no servidor:`, err);
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`✅ Site de controle rodando em http://0.0.0.0:${server.address().port}`);

    // Rotina automática de limpeza de eventos passados
    limpezaEventos.iniciarRotinaLimpezaAutomatica();

    // Sincroniza dados da planilha ao iniciar o servidor
    if (typeof cultoMulheres.sincronizarInscricoesComNuvem === 'function' && process.env.NODE_ENV !== 'test') {
      cultoMulheres.sincronizarInscricoesComNuvem().catch(err => {
        console.warn('[Web] Aviso na sincronização inicial de Mulheres com a planilha Google:', err.message);
      });
    }
    if (typeof saudeMulher.sincronizarInscricoesComNuvemSaudeMulher === 'function' && process.env.NODE_ENV !== 'test') {
      saudeMulher.sincronizarInscricoesComNuvemSaudeMulher().catch(err => {
        console.warn('[Web] Aviso na sincronização inicial de Saúde da Mulher com a planilha Google:', err.message);
      });
    }
    if (typeof treinamentoIntercessao.sincronizarInscricoesComNuvemIntercessao === 'function' && process.env.NODE_ENV !== 'test') {
      treinamentoIntercessao.sincronizarInscricoesComNuvemIntercessao().catch(err => {
        console.warn('[Web] Aviso na sincronização inicial de Intercessão com a planilha Google:', err.message);
      });
    }
  });

  return server;
}

// Removido getUsers que não estava definido e corrigido exportação
module.exports = { startWebServer, addUser, sanitizarParaLog };
