#!/usr/bin/env node
// Revisión de salud de las dependencias de la Will App.
// SOLO LEE: no cambia ningún archivo, no abre PR, no escribe en GitHub ni en Vercel.
// Uso local:   node scripts/salud-dependencias.mjs
// En Actions:  lo lanza .github/workflows/salud-dependencias.yml (necesita GITHUB_TOKEN para mirar Dependabot).
// Salida: informe en texto (y en el resumen del run). Código de salida 1 si hay algún ROJO,
// salvo en MODO=informe (PRs), donde siempre sale 0.
// Regla: si una comprobación no puede ejecutarse (registro npm o GitHub caídos), se informa como
// «NO comprobado» y nunca como verde.
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hallazgos = []; // { nivel: 'ROJO'|'AMARILLO'|'INFO'|'OK', id, titulo, detalle }
const add = (nivel, id, titulo, detalle = '') => hallazgos.push({ nivel, id, titulo, detalle });
const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const json = (txt) => { try { return JSON.parse(txt); } catch { return null; } };
const major = (v) => Number(String(v).match(/\d+/)?.[0]);
const informe = process.env.MODO === 'informe';
const enActions = process.env.GITHUB_ACTIONS === 'true';
const hayArreglo = (fix) => fix === true || (fix !== null && typeof fix === 'object');

let semver = null;
try { semver = require('semver'); } catch { semver = null; }

const comoRango = (txt) => {
  const t = String(txt ?? '').trim().replace(/^v/i, '');
  if (!t) return null;
  if (/^\d+$/.test(t)) return `${t}.x`;
  if (/^\d+\.\d+$/.test(t)) return `${t}.x`;
  if (semver?.validRange(t)) return t;
  return t;
};
const versionCumple = (ver, expr) => {
  if (!semver) return null;
  const rango = comoRango(expr);
  if (!rango || !semver.validRange(rango)) return null;
  return semver.satisfies(String(ver).replace(/^v/i, ''), rango, { includePrerelease: false });
};
const rangosCompatibles = (a, b) => {
  if (!semver) return null;
  const ra = comoRango(a);
  const rb = comoRango(b);
  if (!ra || !rb || !semver.validRange(ra) || !semver.validRange(rb)) return null;
  try { return semver.intersects(ra, rb); } catch { return null; }
};

const leerVersionDeArchivo = (ruta) => {
  if (!existsSync(ruta)) return { ok: false, motivo: `No existe el archivo de versión de Node del CI (${ruta}).` };
  const crudo = readFileSync(ruta, 'utf8');
  if (ruta.endsWith('package.json') || ruta.endsWith('.json')) {
    const p = json(crudo);
    const v = p?.devEngines?.runtime?.version ?? p?.engines?.node ?? p?.volta?.node;
    if (!v) return { ok: false, motivo: `${ruta} no declara engines.node (ni volta.node / devEngines.runtime).` };
    return { ok: true, rango: String(v), fuente: `${ruta} → ${v}` };
  }
  const linea = crudo.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).find(Boolean);
  if (!linea) return { ok: false, motivo: `${ruta} está vacío: el CI no fija una versión de Node comprobable.` };
  return { ok: true, rango: linea, fuente: `${ruta} → ${linea}` };
};

const auditEsCorrecto = (parsed) => Boolean(
  parsed
  && !parsed.error
  && parsed.metadata
  && typeof parsed.metadata === 'object'
  && parsed.vulnerabilities
  && typeof parsed.vulnerabilities === 'object'
  && !Array.isArray(parsed.vulnerabilities),
);

const assigneesDeEntrada = (bloque) => {
  const lineas = bloque.split(/\r?\n/);
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    if (/^\s*#/.test(linea) || !linea.trim()) continue;
    const m = linea.match(/^(\s*)assignees:\s*(.*)$/);
    if (!m) continue;
    const resto = m[2].replace(/#.*$/, '').trim();
    if (resto && resto !== '[]' && resto !== 'null' && resto !== '~') {
      const inner = resto.replace(/^\[/, '').replace(/\]$/, '').trim();
      if (inner) return true;
    }
    for (let j = i + 1; j < lineas.length; j++) {
      if (/^\s*#/.test(lineas[j]) || !lineas[j].trim()) continue;
      if (/^\s+-\s+\S+/.test(lineas[j])) return true;
      return false;
    }
    return false;
  }
  return false;
};

const pkg = json(readFileSync('package.json', 'utf8'));
const lock = existsSync('package-lock.json') ? json(readFileSync('package-lock.json', 'utf8')) : null;

// ---- S1. El lockfile (la lista exacta de versiones) está sano y coincide con package.json
{
  if (!lock) {
    add('ROJO', 'S1', 'No existe package-lock.json', 'Sin él, cada instalación puede traer versiones distintas.');
  } else {
    const r = run('npm', ['ls', '--all', '--json']);
    const d = json(r.stdout);
    const problemas = d?.problems ?? [];
    if (!d || d.error || !d.name) add('ROJO', 'S1', 'npm ls no pudo ejecutarse: lockfile NO comprobado (esto no es un verde)', (r.stderr || '').slice(0, 400));
    else if (problemas.length) add('ROJO', 'S1', `package-lock.json con ${problemas.length} problema(s)`, problemas.slice(0, 8).join('\n'));
    else add('OK', 'S1', 'package-lock.json coherente con package.json');
  }
}

// ---- S2. Versión de Node alineada: engines (package.json) = CI = instalación = lo que exigen las dependencias
{
  const eng = pkg.engines?.node;
  const motor = major(eng);
  const ci = existsSync('.github/workflows/ci.yml') ? readFileSync('.github/workflows/ci.yml', 'utf8') : '';
  const ciVersion = ci.match(/^\s*node-version:\s*['"]?([^\s'"]+)/m)?.[1];
  const ciFile = ci.match(/^\s*node-version-file:\s*['"]?([^\s'"]+)/m)?.[1];
  const prob = [];
  const noComprobado = [];
  if (!semver) noComprobado.push('No está disponible el módulo semver (hace falta npm ci antes de esta revisión): rangos de Node NO comprobados.');
  if (!eng) prob.push('package.json no declara engines.node (Vercel usaría la versión que tenga el proyecto por defecto).');

  let ciRango = null;
  let ciFuente = '';
  if (ciVersion) {
    ciRango = ciVersion;
    ciFuente = `node-version ${ciVersion}`;
  } else if (ciFile) {
    const leido = leerVersionDeArchivo(ciFile);
    if (!leido.ok) prob.push(leido.motivo);
    else {
      ciRango = leido.rango;
      ciFuente = leido.fuente;
    }
  } else {
    prob.push('El CI no fija la versión de Node.');
  }

  if (eng && ciRango) {
    const ok = rangosCompatibles(ciRango, eng);
    if (ok === false) prob.push(`El CI usa Node ${ciFuente} y engines pide ${eng}.`);
    else if (ok === null && semver) noComprobado.push(`No se pudo comparar el rango de Node del CI (${ciFuente}) con engines (${eng}).`);
  }

  if (eng) {
    const ok = versionCumple(process.versions.node, eng);
    if (ok === false) prob.push(`Esta revisión corre en Node ${process.versions.node}, engines pide ${eng}.`);
    else if (ok === null && semver) noComprobado.push(`No se pudo interpretar engines.node (${eng}) para contrastarlo con Node ${process.versions.node}.`);
  }

  // ¿alguna dependencia exige un Node más nuevo que el que declaramos?
  // Se compara con la versión completa que de verdad se usa (setup-node y Vercel toman la última 24.x)
  // y, aparte, con el suelo que permite engines (24.0.0): lo segundo solo se informa.
  const exigentes = [], suelo = [], ilegibles = [];
  const minimo = motor ? `${motor}.0.0` : null;
  for (const [ruta, p] of Object.entries(lock?.packages ?? {})) {
    if (!ruta || !p.engines?.node) continue;
    const nombre = `${ruta.replace(/^.*node_modules\//, '')}${p.optional ? ' (opcional)' : ''} (pide Node ${p.engines.node})`;
    const admiteActual = versionCumple(process.versions.node, p.engines.node);
    if (admiteActual === false) exigentes.push(nombre);
    else if (admiteActual === null) ilegibles.push(nombre);
    else if (minimo) {
      const admiteSuelo = versionCumple(minimo, p.engines.node);
      if (admiteSuelo === false) suelo.push(nombre);
    }
  }
  if (exigentes.length) prob.push(`Dependencias que no admiten el Node con el que corre esta revisión (${process.versions.node}): ${exigentes.slice(0, 6).join(', ')}.`);
  if (ilegibles.length) noComprobado.push(`Rangos de engines de dependencias no interpretados: ${ilegibles.slice(0, 6).join(', ')}.`);
  if (suelo.length) add('INFO', 'S2', `Dependencias que piden más que el mínimo que permite engines (${eng} admite ${minimo}); hoy no afecta porque CI y Vercel usan la última ${motor}.x`, suelo.slice(0, 8).join('\n'));
  if (noComprobado.length) add('ROJO', 'S2', 'Versión de Node NO comprobada (esto no es un verde)', noComprobado.join('\n'));
  if (prob.length) add('ROJO', 'S2', 'Versión de Node desalineada', prob.join('\n'));
  else if (!noComprobado.length) add('OK', 'S2', `Node alineado (engines ${eng}, CI ${ciFuente || 'sin fijar'}, este run ${process.versions.node})`);
}

// ---- S3. Los overrides (reglas que obligan a una versión) siguen haciendo falta y no se quedan cortos
// Si npm audit falla (registro caído, red), el resultado NO puede contar como «sin avisos».
const auditRun = run('npm', ['audit', '--json']);
const auditJson = json(auditRun.stdout);
const auditOk = auditEsCorrecto(auditJson);
const audit = auditOk ? auditJson : { vulnerabilities: {} };
const vulnerables = new Set(Object.keys(audit.vulnerabilities ?? {}));
{
  const planos = [];
  const recorre = (o, ruta = []) => {
    for (const [k, v] of Object.entries(o ?? {})) {
      if (typeof v === 'string') planos.push({ nombre: k, rango: v, ruta: [...ruta] });
      else if (k !== '.') recorre(v, [...ruta, k]);
    }
  };
  recorre(pkg.overrides);
  const instalados = (n) => Object.entries(lock?.packages ?? {}).filter(([r]) => r.endsWith(`node_modules/${n}`)).map(([, p]) => p.version);
  const sobrantes = [], cortos = [], cortosConAviso = [], sinConsulta = [];
  for (const o of planos) {
    if (!instalados(o.nombre).length) { sobrantes.push(`${o.nombre} ${o.rango}`); continue; }
    const vista = run('npm', ['view', o.nombre, 'version']);
    const ultima = String(vista.stdout ?? '').trim();
    if (vista.error || vista.status !== 0 || !ultima) {
      sinConsulta.push(`${o.nombre} ${o.rango}: npm view no respondió (${(vista.stderr || vista.error?.message || `código ${vista.status}`).toString().slice(0, 120)})`);
      continue;
    }
    if (o.rango.startsWith('^') && major(ultima) > major(o.rango)) {
      const txt = `${o.nombre} ${o.rango} (existe ${ultima})`;
      const v = audit.vulnerabilities?.[o.nombre];
      // Solo bloquea de verdad si hay aviso y npm no ve arreglo dentro de las reglas actuales
      (v && !hayArreglo(v.fixAvailable) ? cortosConAviso : cortos).push(txt);
    }
  }
  if (cortosConAviso.length) add('ROJO', 'S3', 'Override que bloquea la corrección de un aviso', cortosConAviso.join('\n'));
  if (sobrantes.length) add('AMARILLO', 'S3', 'Override que ya no tiene paquete al que aplicarse (sobra)', sobrantes.join('\n'));
  if (cortos.length) add('INFO', 'S3', 'Overrides que fijan una versión mayor anterior a la última existente (hoy sin aviso)', cortos.join('\n'));
  if (sinConsulta.length) add('AMARILLO', 'S3', 'Overrides NO comprobados: falló la consulta de versión en el registro (esto no es un verde)', sinConsulta.join('\n'));
  if (!auditOk) add('AMARILLO', 'S3', 'Overrides sin contraste con avisos (npm audit no respondió)');
  else if (!cortosConAviso.length && !sobrantes.length && !sinConsulta.length) add('OK', 'S3', `${planos.length} overrides comprobados: ninguno sobra ni bloquea un aviso`);
}

// ---- S4. Avisos de seguridad conocidos (npm audit)
{
  const v = audit.vulnerabilities ?? {};
  if (!auditOk) add('ROJO', 'S4', 'npm audit no pudo ejecutarse: avisos de seguridad NO comprobados (esto no es un verde)', (auditRun.stderr || JSON.stringify(auditJson?.error ?? {})).slice(0, 400));
  const lista = Object.entries(v).map(([n, d]) => `${n} (${d.severity}${hayArreglo(d.fixAvailable) ? '' : ', sin arreglo disponible'})`);
  const graves = Object.values(v).filter((d) => ['high', 'critical'].includes(d.severity)).length;
  if (graves) add('ROJO', 'S4', `${lista.length} paquete(s) con aviso de seguridad, ${graves} alto/crítico`, lista.join('\n'));
  else if (lista.length) add('AMARILLO', 'S4', `${lista.length} paquete(s) con aviso de seguridad (moderado/bajo)`, lista.join('\n'));
  else if (auditOk) add('OK', 'S4', 'npm audit sin avisos');
}

// ---- S5. Dependencias directas muy atrasadas (informativo: Dependabot de versiones está en 0 PR por decisión)
{
  const r = run('npm', ['outdated', '--json']);
  const crudo = json(r.stdout || '{}');
  const fallo = !crudo || Boolean(crudo.error);
  const d = fallo ? {} : crudo;
  if (fallo) add('INFO', 'S5', 'npm outdated no pudo ejecutarse (no comprobado)', String(crudo?.error?.summary ?? r.stderr ?? '').slice(0, 300));
  const atrasadas = Object.entries(d).filter(([n]) => pkg.dependencies?.[n] || pkg.devDependencies?.[n])
    .map(([n, x]) => ({ n, actual: x.current, ultima: x.latest, saltos: major(x.latest) - major(x.current) }))
    .filter((x) => x.saltos >= 1);
  const muy = atrasadas.filter((x) => x.saltos >= 2);
  if (muy.length) add('INFO', 'S5', 'Dependencias directas con 2 o más versiones mayores de retraso (revisión trimestral)', muy.map((x) => `${x.n} ${x.actual} → ${x.ultima}`).join('\n'));
  if (atrasadas.length) add('INFO', 'S5', `${atrasadas.length} dependencia(s) directa(s) con versión mayor nueva`, atrasadas.map((x) => `${x.n} ${x.actual} → ${x.ultima}`).join('\n'));
  else if (!fallo) add('OK', 'S5', 'Sin dependencias directas atrasadas una versión mayor');
}

// ---- S8. Firmas del registro npm (cadena de suministro): cada paquete instalado está firmado por el registro
{
  const r = run('npm', ['audit', 'signatures', '--json']);
  const d = json(r.stdout);
  if (!d || d.error) add('ROJO', 'S8', 'npm audit signatures no pudo ejecutarse: firmas NO comprobadas (esto no es un verde)', String(d?.error?.summary ?? r.stderr ?? '').slice(0, 400));
  else {
    const malas = [...(d.invalid ?? []), ...(d.missing ?? [])].map((x) => `${x.name}@${x.version}`);
    if ((d.invalid ?? []).length) add('ROJO', 'S8', 'Paquetes con firma del registro NO válida (posible paquete manipulado): no fusionar ni desplegar', malas.join('\n'));
    else if (malas.length) add('AMARILLO', 'S8', 'Paquetes sin firma del registro', malas.join('\n'));
    else add('OK', 'S8', 'Todas las firmas del registro npm son válidas');
  }
}

// ---- S6. Dependabot: runs en error y PR sin dueño o con demasiada espera (necesita GITHUB_TOKEN)
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const FALLOS_DEPENDABOT = new Set(['failure', 'timed_out']);
if (!repo) {
  if (enActions && !informe) add('ROJO', 'S6', 'Dependabot NO comprobado: falta GITHUB_REPOSITORY en un run estricto (esto no es un verde)');
  else add('INFO', 'S6', 'Dependabot no comprobado (falta GITHUB_REPOSITORY; es normal en local)');
} else {
  const api = async (ruta) => {
    const r = await fetch(`https://api.github.com/repos/${repo}${ruta}`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`${ruta} → HTTP ${r.status}`);
    return r.json();
  };
  const dias = (iso) => (Date.now() - new Date(iso).getTime()) / 86400000;
  try {
    const runs = (await api('/actions/runs?event=dynamic&per_page=100')).workflow_runs.filter((r) => r.path?.includes('dependabot'));
    const recientes = runs.filter((r) => FALLOS_DEPENDABOT.has(r.conclusion) && dias(r.created_at) <= 7);
    const porPaquete = new Map();
    for (const r of recientes) {
      const p = r.name.match(/for (\S+) - Update/)?.[1] ?? r.name;
      const prev = porPaquete.get(p);
      // Conservar el fallo (o timeout) más reciente por dependencia, sin fiarse del orden de la API.
      if (!prev || new Date(r.created_at) > new Date(prev.created_at)) porPaquete.set(p, r);
    }
    const rojos = [], amarillos = [];
    for (const [p, r] of porPaquete) {
      const hay = runs.some((x) => x.conclusion === 'success' && x.name.includes(`for ${p} `) && new Date(x.created_at) > new Date(r.created_at));
      if (hay) continue; // luego se resolvió
      const etiqueta = r.conclusion === 'timed_out' ? 'timeout' : 'error';
      (vulnerables.has(p) ? rojos : amarillos).push(`${p} (${etiqueta}): ${r.html_url} (${r.created_at.slice(0, 16).replace('T', ' ')} UTC)`);
    }
    if (rojos.length) add('ROJO', 'S6', 'Dependabot terminó en error o timeout y el paquete sigue con aviso', rojos.join('\n'));
    if (amarillos.length) add('AMARILLO', 'S6', 'Dependabot terminó en error o timeout (el paquete ya no figura con aviso)', amarillos.join('\n'));
    if (!rojos.length && !amarillos.length) add('OK', 'S6', `Dependabot sin errores sin resolver en 7 días (${runs.length} runs vistos)`);

    const prs = (await api('/pulls?state=open&per_page=100')).filter((p) => p.user?.login === 'dependabot[bot]');
    const sinDueno = prs.filter((p) => !p.assignees?.length);
    const viejas14 = prs.filter((p) => dias(p.created_at) > 14);
    const viejas7 = prs.filter((p) => dias(p.created_at) > 7 && dias(p.created_at) <= 14);
    const fila = (p) => `#${p.number} ${p.title} (abierta hace ${Math.floor(dias(p.created_at))} d)`;
    if (viejas14.length) add('ROJO', 'S6', 'PR de Dependabot abiertas más de 14 días', viejas14.map(fila).join('\n'));
    if (viejas7.length) add('AMARILLO', 'S6', 'PR de Dependabot abiertas más de 7 días', viejas7.map(fila).join('\n'));
    if (sinDueno.length) add('AMARILLO', 'S6', 'PR de Dependabot sin responsable asignado', sinDueno.map(fila).join('\n'));
    // Aviso con arreglo disponible pero sin PR de Dependabot ni run reciente (caso ws del 02-12-2026)
    const sinPr = [...vulnerables].filter((n) => hayArreglo(audit.vulnerabilities[n].fixAvailable)
      && !prs.some((p) => p.title.includes(` ${n} `) || p.head?.ref?.includes(n))
      && !runs.some((r) => r.name.includes(`for ${n} `) && dias(r.created_at) <= 7));
    if (sinPr.length) add('AMARILLO', 'S6', 'Aviso con arreglo disponible y sin PR de Dependabot (si sigue así en el run de mañana, escalar)', sinPr.join('\n'));
    if (!viejas14.length && !viejas7.length && !sinDueno.length) add('OK', 'S6', `${prs.length} PR de Dependabot abiertas, todas con dueño y de menos de 7 días`);
  } catch (e) {
    const nivel = (!informe && (enActions || process.env.MODO === 'estricto')) ? 'ROJO' : 'AMARILLO';
    add(nivel, 'S6', 'No se pudo consultar a GitHub: Dependabot NO comprobado (esto no es un verde)', String(e.message));
  }
}

// ---- S7. dependabot.yml con responsable
{
  const f = '.github/dependabot.yml';
  if (!existsSync(f)) add('ROJO', 'S7', 'Falta .github/dependabot.yml');
  else {
    const bloques = readFileSync(f, 'utf8').split(/^\s*-\s*package-ecosystem:/m).slice(1);
    const sin = bloques.filter((b) => !assigneesDeEntrada(b)).map((b) => b.trim().split(/\s/)[0]);
    if (!bloques.length) add('ROJO', 'S7', 'dependabot.yml sin entradas package-ecosystem');
    else if (sin.length) add('AMARILLO', 'S7', 'Entradas de dependabot.yml sin assignees: sus PR nacen sin dueño', sin.join('\n'));
    else add('OK', 'S7', `dependabot.yml asigna dueño en las ${bloques.length} entradas`);
  }
}

// ---- Informe
const orden = { ROJO: 0, AMARILLO: 1, INFO: 2, OK: 3 };
hallazgos.sort((a, b) => orden[a.nivel] - orden[b.nivel] || a.id.localeCompare(b.id));
const icono = { ROJO: '🔴', AMARILLO: '🟡', INFO: '🔵', OK: '🟢' };
const rojos = hallazgos.filter((h) => h.nivel === 'ROJO').length;
const amarillos = hallazgos.filter((h) => h.nivel === 'AMARILLO').length;
const estado = rojos ? 'ROJO' : amarillos ? 'AMARILLO' : 'VERDE';
const ahora = new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
let md = `# Salud de dependencias · Will App · ${estado}\n\nRevisión: ${ahora} (hora de Madrid). ${rojos} rojo(s), ${amarillos} amarillo(s).\n\n`;
for (const h of hallazgos) {
  md += `${icono[h.nivel]} **${h.id} · ${h.titulo}**\n`;
  if (h.detalle) md += h.detalle.split('\n').map((l) => `   - ${l}`).join('\n') + '\n';
}
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
process.exit(rojos && !informe ? 1 : 0);
