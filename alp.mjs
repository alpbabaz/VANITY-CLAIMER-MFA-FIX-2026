import tls from 'tls';
import WebSocket from 'ws';
import http2 from 'http2';
import fs from 'fs';

let config;
try {
    const configContent = fs.readFileSync('./config.json', 'utf-8');
    config = JSON.parse(configContent.replace(/^\uFEFF/, ''));
} catch (error) {
    console.error("Failed to read config:", error);
    process.exit(1);
}

let mfaToken = null;
let savedTicket = null;
const guilds = {};
const VANITY_REQUEST_COUNT = 1;
const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    'Authorization': config.discordToken,
    'Content-Type': 'application/json',
    'X-Super-Properties': 'eyJvcyI6IldpbmRvd3MiLCJicm93c2VyIjoiRmlyZWZveCIsImRldmljZSI6IiIsInN5c3RlbV9sb2NhbGUiOiJ0ci1UUiIsImJyb3dzZXJfdXNlcl9hZ2VudCI6Ik1vemlsbGEvNS4wIChXaW5kb3dzIE5UIDEwLjA7IFdpbjY0OyB4NjQ7IHJ2OjEzMy4wKSBHZWNrby8yMDEwMDEwMSBGaXJlZm94LzEzMy4wIiwiYnJvd3Nlcl92ZXJzaW9uIjoiMTMzLjAiLCJvc192ZXJzaW9uIjoiMTAiLCJyZWZlcnJlciI6Imh0dHBzOi8vd3d3Lmdvb2dsZS5jb20vIiwicmVmZXJyaW5nX2RvbWFpbiI6Ind3dy5nb29nbGUuY29tIiwic2VhcmNoX2VuZ2luZSI6Imdvb2dsZSIsInJlZmVycmVyX2N1cnJlbnQiOiIiLCJyZWZlcnJpbmdfZG9tYWluX2N1cnJlbnQiOiIiLCJyZWxlYXNlX2NoYW5uZWwiOiJjYW5hcnkiLCJjbGllbnRfYnVpbGRfbnVtYmVyIjozNTYxNDAsImNsaWVudF9ldmVudF9zb3VyY2UiOm51bGwsImhhc19jbGllbnRfbW9kcyI6ZmFsc2V9'
};

console.log("Sniper opened...");
console.log("Ticket sending & MFA fixing...");

const log = {
    info: (...args) => console.log("[INFO]", ...args),
    warn: (...args) => console.warn("[WARN]", ...args),
    error: (...args) => console.error("[ERROR]", ...args),
};

const vanityHeadersCache = {
    "Content-Type": "application/json",
    "X-Context-Properties": "eyJsb2NhdGlvbiI6IlNlcnZlciBTZXR0aW5ncyJ9",
    "Origin": "https://discord.com",
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Referer": "https://discord.com/channels/@me",
    "X-Debug-Options": "bugReporterEnabled",
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
    "DNT": "1",
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    "TE": "trailers"
};

class SessionManager {
    constructor() {
        this.session = null;
        this.isConnecting = false;
        this.createSession();
    }
    createSession() {
        if (this.isConnecting) return;
        this.isConnecting = true;
        if (this.session) {
            this.session.destroy();
        }
        this.session = http2.connect("https://canary.discord.com", {
            settings: { enablePush: false, initialWindowSize: 65535 },
            ALPNProtocols: ['h2'],
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
            secureContext: tls.createSecureContext({
                ciphers: 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:AES256-SHA:RC4-SHA:DES-CBC3-SHA',
                rejectUnauthorized: true,
                minVersion: 'TLSv1.3',
                maxVersion: 'TLSv1.3'
            })
        });
        this.session.on('socket', (socket) => {
            socket.setNoDelay(true);
        });
        this.session.on('error', (err) => {
            log.error("HTTP/2 account error:", err);
            this.isConnecting = false;
            setTimeout(() => this.createSession(), 1000);
        });
        this.session.on('connect', () => {
            log.info("HTTP/2 connected");
            this.isConnecting = false;
        });
        this.session.on('close', () => {
            log.warn("HTTP/2 connection closed");
            this.isConnecting = false;
            setTimeout(() => this.createSession(), 1000);
        });
    }
    async request(method, path, customHeaders = {}, body = null) {
        if (!this.session || this.session.destroyed) {
            await new Promise(resolve => setTimeout(resolve, 500));
            this.createSession();
        }
        const requestHeaders = {
            ...headers,
            ...customHeaders,
            ":method": method,
            ":path": path,
            ":authority": "canary.discord.com",
            ":scheme": "https"
        };
        return new Promise((resolve, reject) => {
            const stream = this.session.request(requestHeaders);
            const chunks = [];
            stream.on("data", chunk => chunks.push(chunk));
            stream.on("end", () => {
                try {
                    resolve(Buffer.concat(chunks).toString());
                } catch (err) {
                    reject(err);
                }
            });
            stream.on("error", reject);
            if (body) stream.end(body);
            else stream.end();
        });
    }

    fireFast(method, path, customHeaders = {}, body = null) {
        if (!this.session || this.session.destroyed) {
            this.createSession();
            return null;
        }
        const requestHeaders = {
            ...headers,
            ...customHeaders,
            ":method": method,
            ":path": path,
            ":authority": "canary.discord.com",
            ":scheme": "https"
        };
        const stream = this.session.request(requestHeaders);
        if (body) stream.end(body);
        else stream.end();
        return stream;
    }
}

const sessionManager = new SessionManager();

async function refreshMfaToken() {
    try {
        const initialResponse = await sessionManager.request("PATCH", `/api/v9/guilds/${config.guildId}/vanity-url`);
        const data = JSON.parse(initialResponse);
        if (data.code === 60003) {
            savedTicket = data.mfa.ticket;
            const mfaResponse = await sessionManager.request(
                "POST",
                "/api/v9/mfa/finish",
                {
                    "Content-Type": "application/json",
                },
                `{"ticket":"${savedTicket}","mfa_type":"password","data":"${config.password}"}`
            );
            const mfaData = JSON.parse(mfaResponse);
            if (mfaData.token) {
                mfaToken = mfaData.token;
                return true;
            } else {
                return false;
            }
        } else if (data.code === 200) {
            return true;
        } else {
            return false;
        }
    } catch (error) {
        return false;
    }
}

async function vanityUpdate(find) {
    try {
        log.info(`Vanity URL updating: ${find}`);
        const vanityHeaders = {
            ...vanityHeadersCache,
            "X-Discord-MFA-Authorization": mfaToken || ''
        };
        const requestBody = `{"code":"${find}"}`;
        
        let vanityResponse = "";
        const streams = [];
        for (let i = 0; i < VANITY_REQUEST_COUNT; i++) {
            const stream = sessionManager.fireFast(
                "PATCH",
                `/api/v9/guilds/${config.guildId}/vanity-url`,
                vanityHeaders,
                requestBody
            );
            if (stream) streams.push(stream);
        }

        if (streams.length === 0) return;
        
        const firstStream = streams[0];
        let responseData = "";
        
        await new Promise((resolve) => {
            firstStream.on("data", chunk => { responseData += chunk.toString(); });
            firstStream.on("end", () => resolve());
            firstStream.on("error", () => resolve());
        });

        vanityResponse = responseData;
        let vanityData;
        try {
            vanityData = JSON.parse(vanityResponse);
        } catch (e) {
            log.error("Vanity JSON parse error:", vanityResponse);
            return;
        }
        
        if (vanityData.code === 60003) {
            const mfa = await refreshMfaToken();
            if (!mfa) {
                log.warn("MFA token refresh failed, cannot retry vanity update");
                return;
            }
            vanityHeaders["X-Discord-MFA-Authorization"] = mfaToken || "";
            vanityResponse = await sessionManager.request(
                "PATCH",
                `/api/v9/guilds/${config.guildId}/vanity-url`,
                vanityHeaders,
                requestBody
            );
            try {
                vanityData = JSON.parse(vanityResponse);
            } catch (e) {
                log.error("Vanity JSON parse error after MFA retry:", vanityResponse);
                return;
            }
        }
        
        if (vanityData.code === find || vanityData.vanity_url_code === find) {
            log.info(`Vanity URL updated: ${find}`);
        } else {
            log.warn("Vanity update response:", vanityData);
        }
    } catch (error) {
        log.error('Vanity URL request error:', error);
    }
}

const guildUpdateBuffer = Buffer.from('"t":"GUILD_UPDATE"');
const readyBuffer = Buffer.from('"t":"READY"');
const idBuffer = Buffer.from('"id":"');
const premiumBuffer = Buffer.from('"premium_subscription_count":');
const opBuffer = Buffer.from('"op":');

function connectWebSocket() {
    const websocket = new WebSocket("wss://gateway-us-east1-b.discord.gg?v=9&encoding=json", {
        headers: {
            'User-Agent': headers['User-Agent'],
            'Origin': 'https://canary.discord.com'
        },
        handshakeTimeout: 30000,
        perMessageDeflate: false,
        minVersion: 'TLSv1.3',
        maxVersion: 'TLSv1.3'
    });
    
    websocket.onclose = (event) => {
        log.warn(`Websocket closed: ${event.reason} code: ${event.code}`);
        setTimeout(connectWebSocket, 100);
    };
    websocket.onerror = (error) => {
        log.error("WebSocket error:", error);
        websocket.close();
    };
    websocket.onopen = () => {
        log.info("WebSocket connected");
        if (websocket._socket) {
            websocket._socket.setNoDelay(true);
        }
    };

    const identifyPayload = `{"op":2,"d":{"token":"${config.discordToken}","intents":1,"properties":{"os":"${config.os || 'Windows'}","browser":"${config.browser || 'Firefox'}","device":"alp"}}}`;

    websocket.on('message', (data) => {
        try {
            if (data.includes(guildUpdateBuffer)) {
                const idIndex = data.indexOf(idBuffer);
                if (idIndex !== -1) {
                    const startId = idIndex + idBuffer.length;
                    let endId = startId;
                    while (data[endId] !== 34) endId++;
                    const guildId = data.subarray(startId, endId).toString('utf8');
                    
                    const find = guilds[guildId];
                    if (find) {
                        const premiumIndex = data.indexOf(premiumBuffer);
                        if (premiumIndex !== -1) {
                            const startPrem = premiumIndex + premiumBuffer.length;
                            let endPrem = startPrem;
                            while (data[endPrem] >= 48 && data[endPrem] <= 57) endPrem++;
                            
                            let premiumCount = 0;
                            for (let i = startPrem; i < endPrem; i++) {
                                premiumCount = premiumCount * 10 + (data[i] - 48);
                            }
                            
                            if (premiumCount < 14) {
                                const requestBody = `{"code":"${find}"}`;
                                const vanityHeaders = {
                                    ...vanityHeadersCache,
                                    "X-Discord-MFA-Authorization": mfaToken || '',
                                    ":method": "PATCH",
                                    ":path": `/api/v9/guilds/${config.guildId}/vanity-url`,
                                    ":authority": "canary.discord.com",
                                    ":scheme": "https",
                                    "Authorization": config.discordToken
                                };
                                
                                if (sessionManager.session && !sessionManager.session.destroyed) {
                                    for (let i = 0; i < VANITY_REQUEST_COUNT; i++) {
                                        const stream = sessionManager.session.request(vanityHeaders);
                                        stream.end(requestBody);
                                    }
                                    log.info(`Fired blind ultra-fast HTTP2 stream for vanity: ${find}`);
                                } else {
                                    vanityUpdate(find);
                                }
                            }
                        }
                    }
                }
                return;
            }

            if (data.includes(readyBuffer)) {
                const payload = JSON.parse(data.toString('utf8'));
                payload.d.guilds.forEach((guild) => {
                    if (guild.vanity_url_code) {
                        guilds[guild.id] = guild.vanity_url_code;
                        console.log(`VANITY => ${guild.vanity_url_code}\x1b[0m`);
                    }
                });
                log.info("Discord login completed, tracking vanity");
                return;
            }

            const opIndex = data.indexOf(opBuffer);
            if (opIndex !== -1) {
                const startOp = opIndex + opBuffer.length;
                let endOp = startOp;
                while (data[endOp] >= 48 && data[endOp] <= 57) endOp++;
                let op = 0;
                for (let i = startOp; i < endOp; i++) {
                    op = op * 10 + (data[i] - 48);
                }
                
                if (op === 10) {
                    websocket.send(identifyPayload);
                } else if (op === 7) {
                    log.warn("Discord requested reconnect, reconnecting...");
                    websocket.close();
                }
            }
        } catch (error) {
            log.error("WebSocket message processing error:", error);
        }
    });
}

async function initialize() {
    try {
        await refreshMfaToken();
        log.info("Startup operations completed");
        connectWebSocket();
        setInterval(refreshMfaToken, 250 * 1000);
        setInterval(() => sessionManager.fireFast("HEAD", "/", {}, null), 3600000);
    } catch (error) {
        log.error("Startup error:", error);
        setTimeout(initialize, 1000);
    }
}

initialize();
process.title = "alp";
process.on('uncaughtException', (err) => {
    log.error("Unexpected error:", err);
});
process.on('unhandledRejection', (reason) => {
    log.error("Unhandled Promise rejection:", reason);
});