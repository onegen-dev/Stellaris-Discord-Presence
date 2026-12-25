/**
 * Linux adapter for pont.js, copied beside replacements of tasklist, Powershell
 * and %ProgramFiles% use. Intercepting the process works with `/proc` hence it
 * doesn’t need -cef-enable-debugging.
 */

const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { spawn, execFile } = require("child_process");

const ACTIF = process.platform === "linux";
const HOME = os.homedir();
const ENV = { ...process.env }; // untouched copy: child processes get this one
const PROC = process.env.SRPD_PROC || "/proc";
const existe = (p) => {
    try {
        return fs.existsSync(p);
    } catch (e) {
        return false;
    }
};

const dansPath = (nom) =>
    (ENV.PATH || "")
        .split(":")
        .filter(Boolean)
        .map((d) => path.join(d, nom))
        .find(existe) || null;

function processus() {
    const l = [],
        uid = process.getuid();
    let pids = [];
    try {
        pids = fs.readdirSync(PROC).filter((f) => /^\d+$/.test(f));
    } catch (e) { }
    for (const pid of pids) {
        try {
            const d = path.join(PROC, pid);
            if (fs.statSync(d).uid !== uid) continue;
            const brut = fs.readFileSync(path.join(d, "cmdline"), "utf8");
            if (!brut) continue;
            l.push({
                pid: +pid,
                args: brut.replace(/\0+$/, "").split("\0"),
                comm: fs.readFileSync(path.join(d, "comm"), "utf8").trim(),
            });
        } catch (e) { }
    }
    return l;
}

// Epoch ms at which a process started (field 22 of stat)
function debutProcessus(pid) {
    try {
        const s = fs.readFileSync(path.join(PROC, String(pid), "stat"), "utf8");
        const ticks = +s.slice(s.lastIndexOf(")") + 2).split(" ")[19];
        const boot = +fs
            .readFileSync(path.join(PROC, "stat"), "utf8")
            .match(/^btime (\d+)/m)[1];
        return boot * 1000 + ticks * 10;
    } catch (e) {
        return null;
    }
}

const steamTourne = () => processus().some((p) => p.comm === "steam");
function jeuLance() {
    for (const p of processus()) {
        if (p.args[1] !== "SteamLaunch") continue;
        const id = (p.args.find((a) => /^AppId=\d{1,10}$/.test(a)) || "").slice(6);
        if (id && id !== "0")
            return { appid: id, pid: p.pid, debut: debutProcessus(p.pid) };
    }
    return null;
}

// ── Steam ────────────────────────────────────────────────────────────────────
const FLATPAK = path.join(HOME, ".var/app/com.valvesoftware.Steam");
const RACINES = [
    ENV.SRPD_STEAM,
    path.join(HOME, ".steam/steam"),
    path.join(HOME, ".steam/root"),
    path.join(ENV.XDG_DATA_HOME || path.join(HOME, ".local/share"), "Steam"),
    path.join(HOME, ".steam/debian-installation"),
    path.join(FLATPAK, ".local/share/Steam"),
    path.join(FLATPAK, "data/Steam"),
    path.join(HOME, "snap/steam/common/.local/share/Steam"),
];

const racineSteam = () =>
    RACINES.find((r) => r && existe(path.join(r, "steamapps"))) || null;
function commandeSteam() {
    if (dansPath("steam")) return [dansPath("steam"), []];
    if (existe(FLATPAK) && dansPath("flatpak"))
        return [dansPath("flatpak"), ["run", "com.valvesoftware.Steam"]];
    return null;
}

function lancer(cmd, args) {
    const p = spawn(cmd, args, { detached: true, stdio: "ignore", env: ENV });
    p.on("error", () => { }); // an unhandled 'error' would take the whole bridge down
    p.unref();
    return p;
}

async function relancerSteam(dire) {
    const c = commandeSteam();

    if (!c) {
        dire(
            "Steam command not found. Start it yourself with: steam -cef-enable-debugging",
            "ko",
        );
        return false;
    }

    if (steamTourne()) {
        dire("closing Steam...");
        await new Promise((res) =>
            execFile(c[0], [...c[1], "-shutdown"], { timeout: 15000, env: ENV }, () =>
                res(),
            ),
        );
        for (let i = 0; steamTourne(); i++) {
            if (i >= 40) {
                dire("Steam did not close within 40 s, restart cancelled", "ko");
                return false;
            }
            await new Promise((r) => setTimeout(r, 1000));
        }
        await new Promise((r) => setTimeout(r, 2500));
    }
    dire("starting Steam with -cef-enable-debugging");
    lancer(c[0], [...c[1], "-cef-enable-debugging"]);
    return true;
}

/* ── where Stellaris may keep its saves ───────────────────────────────────────
   Native build: ~/.local/share. Proton: inside the game's prefix. Steam Cloud saves: userdata.
   All of them are returned; the reader keeps whichever holds the newest save. */
function dossiersSauvegardes(appid, bibliotheques) {
    const PDX = "Paradox Interactive/Stellaris/save games";
    const l = [
        path.join(ENV.XDG_DATA_HOME || path.join(HOME, ".local/share"), PDX),
        path.join(HOME, ".local/share", PDX),
        path.join(FLATPAK, ".local/share", PDX),
        path.join(FLATPAK, "data", PDX),
        path.join(HOME, "snap/steam/common/.local/share", PDX),
    ];
    for (const b of bibliotheques)
        for (const d of ["Documents", "My Documents"])
            l.push(
                path.join(
                    b,
                    "compatdata",
                    appid,
                    "pfx/drive_c/users/steamuser",
                    d,
                    PDX,
                ),
            );
    const u = path.join(racineSteam() || "", "userdata");
    try {
        for (const id of fs.readdirSync(u))
            l.push(path.join(u, id, appid, "remote/save games"));
    } catch (e) { }
    const vus = new Set();
    return l.filter((d) => {
        try {
            const r = fs.realpathSync(d);
            return !vus.has(r) && vus.add(r);
        } catch (e) {
            return false;
        }
    });
}

/* ── Discord ──────────────────────────────────────────────────────────────────
   discord-rpc only looks in $XDG_RUNTIME_DIR; Flatpak and Snap builds put the socket deeper. We
   CONNECT rather than test for the file, because a crashed Discord leaves its socket behind. */
const repond = (f) =>
    new Promise((res) => {
        const s = net.createConnection(f);
        const fin = (v) => {
            s.destroy();
            res(v);
        };
        s.setTimeout(1000, () => fin(false));
        s.once("connect", () => fin(true));
        s.once("error", () => fin(false));
    });
async function preparerDiscord() {
    const base = ENV.XDG_RUNTIME_DIR || "/run/user/" + process.getuid();
    const l = [
        base,
        ...[
            "com.discordapp.Discord",
            "com.discordapp.DiscordCanary",
            "dev.vencord.Vesktop",
        ].flatMap((a) => [
            path.join(base, "app", a),
            path.join(base, ".flatpak", a, "xdg-run"),
        ]),
        path.join(base, "snap.discord"),
        ENV.TMPDIR,
        "/tmp",
    ].filter(Boolean);
    for (const d of l)
        for (let i = 0; i < 10; i++) {
            const f = path.join(d, "discord-ipc-" + i);
            if (existe(f) && (await repond(f))) {
                process.env.XDG_RUNTIME_DIR = d;
                return d;
            }
        }
    process.env.XDG_RUNTIME_DIR = base;
    return null;
}

// ── the optional window ──────────────────────────────────────────────────────
const NAVIGATEURS = [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "brave",
    "brave-browser",
    "microsoft-edge",
    "vivaldi",
];
const navigateur = () => NAVIGATEURS.map(dansPath).find(Boolean) || null;
const ouvrirUrl = (url) => {
    const x = dansPath("xdg-open");
    if (x) lancer(x, [url]);
    else console.log("  open by hand: " + url);
};
const fermerFenetre = (profil) => {
    for (const p of processus())
        if (p.args.some((a) => a.includes("--user-data-dir=" + profil))) {
            try {
                process.kill(p.pid, "SIGTERM");
            } catch (e) { }
        }
};
const reduireFenetre = (dire) => {
    const x = dansPath("xdotool");
    if (x && !ENV.WAYLAND_DISPLAY)
        execFile(
            x,
            ["search", "--name", "SRPD", "windowminimize", "%@"],
            { env: ENV },
            () => { },
        );
    else dire("just close this window: the bridge keeps running");
};

/* ── log lines in English ─────────────────────────────────────────────────────
   Translated on the way out, so that the original strings stay untouched and upstream still merges. */
const TRAD = [
    [
        /^table des jeux Discord chargee — (\d+) jeux reconnus$/,
        "Discord game table loaded: $1 games",
    ],
    [
        /^table des jeux Discord indisponible : /,
        "Discord game table unavailable: ",
    ],
    [/^application Discord : /, "Discord application: "],
    [/^Discord connecte \((.*)\) en /, "Discord connected ($1) in "],
    [
        /^Discord a refuse l'application (\d+) — .*/,
        "Discord refused application $1, using the default one",
    ],
    [
        /^Discord injoignable : (.*) n'a pas repondu en /,
        "Discord unreachable: no answer within ",
    ],
    [/^Discord injoignable : /, "Discord unreachable: "],
    [/^envoye a Discord : /, "sent to Discord: "],
    [/^echec setActivity : /, "setActivity failed: "],
    [/^plus de jeu — carte effacee$/, "no game running, activity cleared"],
    [/^pont demarre$/, "bridge started"],
    [/^pont arrete$/, "bridge stopped"],
    [
        /^SharedJSContext introuvable.*/,
        "SharedJSContext not found (is Steam still starting?)",
    ],
    [/^lecture refusee : /, "Steam read refused: "],
    [/^friendStore pas encore pret$/, "Steam's friends data is not ready yet"],
    [
        /^jaquette : magasin Steam injoignable/,
        "cover art: Steam store unreachable",
    ],
    [
        /^pas de jaquette declaree pour l'app (\d+).*/,
        "no cover art declared for app $1",
    ],
    [/^API Steam injoignable : /, "Steam API unreachable: "],
    [/^heures indisponibles : /, "playtime unavailable: "],
    [/^refus : (.*) tourne\..*/, "refused: $1 is running, quit the game first"],
    [/^reglages enregistres$/, "settings saved"],
    [/^demande de l'utilisateur — arret du pont$/, "stopping on request"],
    [/^action impossible : /, "action failed: "],
];
const traduire = (t) => {
    if (/^fr/i.test(ENV.LC_ALL || ENV.LC_MESSAGES || ENV.LANG || "")) return t;
    for (const [de, vers] of TRAD) if (de.test(t)) return t.replace(de, vers);
    return t;
};

module.exports = {
    ACTIF,
    steamTourne,
    jeuLance,
    racineSteam,
    relancerSteam,
    dossiersSauvegardes,
    preparerDiscord,
    navigateur,
    ouvrirUrl,
    fermerFenetre,
    reduireFenetre,
    traduire,
    lancer,
};
