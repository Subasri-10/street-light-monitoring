import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { INITIAL_DEVICES, INITIAL_ZONES, INITIAL_TICKETS, INITIAL_ALERTS, INITIAL_WEATHER, INITIAL_USERS, INITIAL_DIGITAL_TWIN } from './src/data/mockData';
import { StreetLightDevice, MaintenanceTicket, AlertNotification, WeatherData, DigitalTwinNode } from './src/types';

const app = express();
const PORT = 3000;

app.use(express.json());

// In-Memory Data Store
let devices: StreetLightDevice[] = [...INITIAL_DEVICES];
let tickets: MaintenanceTicket[] = [...INITIAL_TICKETS];
let alerts: AlertNotification[] = [...INITIAL_ALERTS];
let weather: WeatherData = { ...INITIAL_WEATHER };
let digitalTwin: DigitalTwinNode[] = [...INITIAL_DIGITAL_TWIN];

// Initialize Supabase Server Client lazily if environment variables exist
function getSupabaseServerClient(): { client: SupabaseClient | null; configured: boolean; url?: string } {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '').trim();

  if (!url || !key || url === 'MY_SUPABASE_URL' || url.includes('YOUR_')) {
    return { client: null, configured: false };
  }

  try {
    const client = createClient(url, key, { auth: { persistSession: false } });
    return { client, configured: true, url };
  } catch (err) {
    console.error('Supabase server client initialization error:', err);
    return { client: null, configured: false, url };
  }
}

// Initialize Gemini AI Client lazily if key exists
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

// Background Telemetry Simulation Loop (Updates real-time energy, temp, fluctuations)
setInterval(() => {
  devices = devices.map(d => {
    if (d.status === 'offline') return d;

    // Small realistic fluctuation in voltage and current
    const vNoise = (Math.random() - 0.5) * 1.5;
    const voltageV = Math.max(200, Math.min(255, Number((d.voltageV + vNoise).toFixed(1))));
    
    // Calculate current based on dimming level & lamp wattage
    let baseWatts = 100;
    if (d.lampType === 'LED-150W') baseWatts = 150;
    if (d.lampType === 'Sodium-250W') baseWatts = 250;
    if (d.lampType === 'Smart-LED-200W') baseWatts = 200;

    const watts = Math.round((d.dimmingLevel / 100) * baseWatts);
    const currentA = Number((watts / (voltageV * (d.powerFactor || 0.95))).toFixed(2));

    return {
      ...d,
      voltageV,
      powerConsumptionW: watts,
      currentA,
      lastSeen: 'Just now'
    };
  });
}, 5000);

// ================= API ENDPOINTS =================

// Healthcheck
app.get('/api/health', (req, res) => {
  const { configured, url } = getSupabaseServerClient();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    totalDevices: devices.length,
    supabase: {
      configured,
      url: url || 'Not set'
    }
  });
});

// Supabase Status Endpoint
app.get('/api/supabase/status', async (req, res) => {
  const { client, configured, url } = getSupabaseServerClient();

  if (!configured || !client) {
    return res.json({
      connected: false,
      configured: false,
      message: 'Supabase credentials not configured in environment (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY). Using in-memory backend cache.',
      url: url || null
    });
  }

  try {
    const { data, error } = await client.from('devices').select('id').limit(1);
    if (error) {
      if (error.code === '42P01' || error.message.includes('relation') || error.message.includes('does not exist')) {
        return res.json({
          connected: true,
          configured: true,
          message: 'Connected to Supabase! Note: "devices" table has not been created yet. Copy and run the SQL schema script in your Supabase SQL Editor.',
          url,
          tableMissing: true
        });
      }
      return res.json({
        connected: false,
        configured: true,
        message: `Supabase database error: ${error.message} (Code: ${error.code || 'UNKNOWN'})`,
        url,
        error
      });
    }

    res.json({
      connected: true,
      configured: true,
      message: `Successfully connected to live Supabase Cloud database! (${data?.length ?? 0} devices verified)`,
      url
    });
  } catch (err: any) {
    res.json({
      connected: false,
      configured: true,
      message: err?.message || 'Network error attempting to reach Supabase project.',
      url
    });
  }
});

// Supabase Data Sync / Seeding Endpoint
app.post('/api/supabase/sync', async (req, res) => {
  const { client, configured } = getSupabaseServerClient();

  if (!configured || !client) {
    return res.status(400).json({
      success: false,
      message: 'Supabase credentials missing. Set VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY to sync live data.'
    });
  }

  try {
    // Format devices for Supabase Public Table format
    const dbDevices = devices.map(d => ({
      id: d.id,
      code: d.code,
      name: d.name,
      zone: d.zone,
      street_name: d.streetName,
      pole_number: d.poleNumber,
      status: d.status,
      dimming_level: d.dimmingLevel,
      power_consumption_w: d.powerConsumptionW,
      voltage_v: d.voltageV,
      current_a: d.currentA,
      power_factor: d.powerFactor,
      temperature_c: d.temperatureC,
      lat: d.lat,
      lng: d.lng,
      last_seen: d.lastSeen,
      lamp_type: d.lampType,
      operating_hours: d.operatingHours,
      installation_date: d.installationDate,
      motion_sensors_active: d.motionSensorsActive,
      power_theft_risk: d.powerTheftRisk,
      firmware_version: d.firmwareVersion,
      last_ota_update: d.lastOtaUpdate,
      weather_adaptive_mode: d.weatherAdaptiveMode,
      health_score: d.healthScore,
      estimated_remaining_life_days: d.estimatedRemainingLifeDays
    }));

    const { error: deviceErr } = await client.from('devices').upsert(dbDevices, { onConflict: 'code' });

    if (deviceErr) {
      return res.status(500).json({
        success: false,
        message: `Failed to sync devices table: ${deviceErr.message}. Make sure you ran the SQL schema creation script!`,
        error: deviceErr
      });
    }

    // Format tickets for Supabase
    const dbTickets = tickets.map(t => ({
      id: t.id,
      ticket_number: t.ticketNumber,
      device_id: t.deviceId,
      device_code: t.deviceCode,
      zone: t.zone,
      issue_type: t.issueType,
      priority: t.priority,
      status: t.status,
      assigned_technician: t.assignedTechnician,
      created_at: t.createdAt,
      resolved_at: t.resolvedAt || null,
      qr_code_value: t.qrCodeValue,
      description: t.description,
      solution_notes: t.solutionNotes || null
    }));

    const { error: ticketErr } = await client.from('maintenance_tickets').upsert(dbTickets, { onConflict: 'ticket_number' });

    res.json({
      success: true,
      message: 'Successfully synced all system devices & tickets to live Supabase Cloud database!',
      syncedDevices: dbDevices.length,
      syncedTickets: dbTickets.length,
      ticketWarning: ticketErr ? ticketErr.message : null
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `Supabase sync failure: ${err?.message || 'Unknown error'}`
    });
  }
});

// Auth Simulation
app.post('/api/auth/login', (req, res) => {
  const { email, role } = req.body;
  const user = INITIAL_USERS.find(u => u.email === email || u.role === role) || INITIAL_USERS[0];
  res.json({
    token: `jwt-demo-${user.id}-${Date.now()}`,
    user
  });
});

// Devices Endpoints
app.get('/api/devices', (req, res) => {
  const { zone, status, search } = req.query;
  let filtered = [...devices];

  if (zone && zone !== 'All Zones') {
    filtered = filtered.filter(d => d.zone === zone);
  }
  if (status && status !== 'all') {
    filtered = filtered.filter(d => d.status === status);
  }
  if (search) {
    const q = String(search).toLowerCase();
    filtered = filtered.filter(d => d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q) || d.streetName.toLowerCase().includes(q));
  }

  res.json({ devices: filtered, count: filtered.length });
});

app.get('/api/devices/:id', (req, res) => {
  const device = devices.find(d => d.id === req.params.id || d.code === req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  res.json(device);
});

// Control Street Light (Single or Batch)
app.post('/api/devices/control', (req, res) => {
  const { deviceIds, action, dimmingLevel, weatherAdaptiveMode } = req.body;

  if (!Array.isArray(deviceIds) || deviceIds.length === 0) {
    return res.status(400).json({ error: 'Invalid deviceIds array' });
  }

  devices = devices.map(d => {
    if (deviceIds.includes(d.id) || deviceIds.includes('ALL')) {
      let updated = { ...d };

      if (action === 'TURN_ON') {
        updated.status = 'online';
        updated.dimmingLevel = dimmingLevel !== undefined ? dimmingLevel : 100;
      } else if (action === 'TURN_OFF') {
        updated.status = 'dimmed';
        updated.dimmingLevel = 0;
      } else if (action === 'SET_DIMMING' && dimmingLevel !== undefined) {
        updated.dimmingLevel = dimmingLevel;
        updated.status = dimmingLevel === 0 ? 'dimmed' : 'online';
      } else if (action === 'TOGGLE_WEATHER_MODE') {
        updated.weatherAdaptiveMode = weatherAdaptiveMode ?? !updated.weatherAdaptiveMode;
      } else if (action === 'REBOOT') {
        updated.lastSeen = 'Rebooting...';
      }
      return updated;
    }
    return d;
  });

  res.json({ success: true, updatedCount: deviceIds.includes('ALL') ? devices.length : deviceIds.length, devices });
});

// Register new smart pole
app.post('/api/devices', (req, res) => {
  const newDev: StreetLightDevice = {
    id: `SL-${1000 + devices.length + 1}`,
    code: req.body.code || `DTC-SL-${devices.length + 1}`,
    name: req.body.name || `Smart Pole DTC-${devices.length + 1}`,
    zone: req.body.zone || 'Downtown Commercial Hub',
    streetName: req.body.streetName || 'Main Street',
    poleNumber: req.body.poleNumber || `P-${200 + devices.length}`,
    status: 'online',
    dimmingLevel: 80,
    powerConsumptionW: 82,
    voltageV: 230.0,
    currentA: 0.35,
    powerFactor: 0.98,
    temperatureC: 35.0,
    lat: req.body.lat || 37.7749 + (Math.random() - 0.5) * 0.02,
    lng: req.body.lng || -122.4194 + (Math.random() - 0.5) * 0.02,
    lastSeen: 'Just now',
    lampType: req.body.lampType || 'LED-100W',
    operatingHours: 10,
    installationDate: new Date().toISOString().split('T')[0],
    motionSensorsActive: true,
    powerTheftRisk: 'none',
    firmwareVersion: 'v2.4.1-esp32',
    lastOtaUpdate: new Date().toISOString().split('T')[0],
    weatherAdaptiveMode: true,
    healthScore: 100,
    estimatedRemainingLifeDays: 1800
  };

  devices.unshift(newDev);
  res.status(201).json(newDev);
});

// Analytics & Summary
app.get('/api/analytics/energy', (req, res) => {
  const totalPowerW = devices.reduce((sum, d) => sum + (d.status === 'offline' ? 0 : d.powerConsumptionW), 0);
  const currentKW = Number((totalPowerW / 1000).toFixed(2));
  
  // Estimated daily kWh based on average 10hr operation
  const todayEnergyKWh = Number((currentKW * 10).toFixed(1));
  const conventionalKWh = Number((todayEnergyKWh * 2.4).toFixed(1)); // sodium lights take 2.4x power
  const kWhSaved = Number((conventionalKWh - todayEnergyKWh).toFixed(1));
  const costSavingsUSD = Number((kWhSaved * 0.18).toFixed(2)); // $0.18 per kWh rate
  const carbonSavedKg = Number((kWhSaved * 0.85).toFixed(1)); // 0.85 kg CO2 per kWh

  const hourlyCurve = [
    { time: '18:00', powerKW: currentKW * 0.4, conventionalKW: currentKW * 2.2 },
    { time: '20:00', powerKW: currentKW * 0.9, conventionalKW: currentKW * 2.4 },
    { time: '22:00', powerKW: currentKW * 0.8, conventionalKW: currentKW * 2.4 },
    { time: '00:00', powerKW: currentKW * 0.5, conventionalKW: currentKW * 2.4 },
    { time: '02:00', powerKW: currentKW * 0.4, conventionalKW: currentKW * 2.4 },
    { time: '04:00', powerKW: currentKW * 0.6, conventionalKW: currentKW * 2.4 },
    { time: '06:00', powerKW: currentKW * 0.2, conventionalKW: currentKW * 1.5 }
  ];

  res.json({
    currentKW,
    todayEnergyKWh,
    conventionalKWh,
    kWhSaved,
    costSavingsUSD,
    carbonSavedKg,
    hourlyCurve,
    zones: INITIAL_ZONES
  });
});

// Maintenance Tickets
app.get('/api/tickets', (req, res) => {
  res.json(tickets);
});

app.post('/api/tickets', (req, res) => {
  const newTicket: MaintenanceTicket = {
    id: `TCK-${8800 + tickets.length + 1}`,
    ticketNumber: `TKT-2026-00${tickets.length + 1}`,
    deviceId: req.body.deviceId,
    deviceCode: req.body.deviceCode,
    zone: req.body.zone || 'Metropolis Center',
    issueType: req.body.issueType || 'General Pole Inspection',
    priority: req.body.priority || 'medium',
    status: 'open',
    assignedTechnician: req.body.assignedTechnician || 'Unassigned Field Tech',
    createdAt: new Date().toISOString(),
    qrCodeValue: `https://smartlight.city.gov/qr/${req.body.deviceCode}/TCK-${8800 + tickets.length + 1}`,
    description: req.body.description || 'Automated ticket triggered by system monitoring.'
  };

  tickets.unshift(newTicket);
  res.status(201).json(newTicket);
});

app.put('/api/tickets/:id', (req, res) => {
  const { status, solutionNotes, assignedTechnician } = req.body;
  tickets = tickets.map(t => {
    if (t.id === req.params.id) {
      return {
        ...t,
        status: status || t.status,
        solutionNotes: solutionNotes || t.solutionNotes,
        assignedTechnician: assignedTechnician || t.assignedTechnician,
        resolvedAt: status === 'resolved' ? new Date().toISOString() : t.resolvedAt
      };
    }
    return t;
  });
  res.json({ success: true, ticket: tickets.find(t => t.id === req.params.id) });
});

// Alerts
app.get('/api/alerts', (req, res) => {
  res.json(alerts);
});

app.post('/api/alerts/read-all', (req, res) => {
  alerts = alerts.map(a => ({ ...a, read: true }));
  res.json({ success: true });
});

// Weather API
app.get('/api/weather', (req, res) => {
  res.json(weather);
});

app.post('/api/weather/override', (req, res) => {
  const { condition, adaptiveDimmingRecommended } = req.body;
  weather = {
    ...weather,
    condition: condition || weather.condition,
    adaptiveDimmingRecommended: adaptiveDimmingRecommended || weather.adaptiveDimmingRecommended
  };

  // Adjust weatherAdaptiveMode lights automatically
  devices = devices.map(d => {
    if (d.weatherAdaptiveMode && d.status !== 'offline' && d.status !== 'fault') {
      return {
        ...d,
        dimmingLevel: weather.adaptiveDimmingRecommended,
        status: 'online'
      };
    }
    return d;
  });

  res.json({ success: true, weather, updatedDevicesCount: devices.filter(d => d.weatherAdaptiveMode).length });
});

// Digital Twin Nodes
app.get('/api/digital-twin', (req, res) => {
  res.json(digitalTwin);
});

app.post('/api/digital-twin/trigger-motion', (req, res) => {
  const { nodeId } = req.body;
  digitalTwin = digitalTwin.map(n => {
    if (n.id === nodeId || nodeId === 'ALL') {
      return { ...n, motionDetected: true, brightness: 100 };
    }
    return n;
  });

  // Automatically reset motion after 6 seconds
  setTimeout(() => {
    digitalTwin = digitalTwin.map(n => {
      if (n.id === nodeId || nodeId === 'ALL') {
        return { ...n, motionDetected: false, brightness: 50 };
      }
      return n;
    });
  }, 6000);

  res.json({ success: true, digitalTwin });
});

// Gemini AI Smart Diagnostics Endpoint
app.post('/api/ai/diagnostics', async (req, res) => {
  const { deviceCode, prompt: userPrompt } = req.body;
  const targetDevice = devices.find(d => d.code === deviceCode || d.id === deviceCode) || devices[2]; // Default to DTC-SL-03 (faulty)

  const aiClient = getGeminiClient();

  if (aiClient) {
    try {
      const promptText = `
You are an expert AI IoT Engineer & Electrical Grid Specialist analyzing a Smart Street Light Pole in a Municipal Grid.
Pole Details:
- Code: ${targetDevice.code}
- Name: ${targetDevice.name}
- Zone: ${targetDevice.zone}
- Status: ${targetDevice.status}
- Voltage: ${targetDevice.voltageV}V (Normal 220-240V)
- Current: ${targetDevice.currentA}A
- Power Factor: ${targetDevice.powerFactor}
- Lamp Temperature: ${targetDevice.temperatureC}°C
- Lamp Type: ${targetDevice.lampType}
- Operating Hours: ${targetDevice.operatingHours} hrs
- Power Theft Risk: ${targetDevice.powerTheftRisk}
- Health Score: ${targetDevice.healthScore}/100

User Request/Query: ${userPrompt || 'Perform comprehensive fault diagnosis and predictive maintenance risk assessment.'}

Provide a structured, JSON response containing:
1. "summary": A 2-sentence executive diagnostic verdict.
2. "rootCause": Probable technical root cause for any anomaly or wear.
3. "failureRiskPercent": Number between 0 and 100 indicating failure probability within 30 days.
4. "actionItems": Array of 3 specific maintenance recommendations for field technicians.
5. "estimatedSavingsKWh": Estimated energy savings if upgrade/fix is implemented.
`;

      const response = await aiClient.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: promptText,
        config: {
          responseMimeType: 'application/json'
        }
      });

      const parsed = JSON.parse(response.text || '{}');
      return res.json({
        source: 'Gemini-3.6-Flash',
        device: targetDevice,
        analysis: parsed
      });
    } catch (err: any) {
      console.error('Gemini AI Diagnostic error:', err);
    }
  }

  // Fallback Rule Engine AI Response
  const isFault = targetDevice.status === 'fault' || targetDevice.temperatureC > 50 || targetDevice.voltageV > 245 || targetDevice.voltageV < 210;
  const risk = isFault ? 88 : targetDevice.operatingHours > 8000 ? 45 : 12;

  res.json({
    source: 'Smart-Rule-AI-Engine',
    device: targetDevice,
    analysis: {
      summary: `Automated AI Diagnostic for Pole ${targetDevice.code}. ${isFault ? 'Critical electrical anomaly detected requiring immediate field inspection.' : 'Luminaire operating within optimal power efficiency bands.'}`,
      rootCause: isFault ? 'Sodium lamp ballast thermal overload and secondary line phase imbalance detected.' : 'Normal wear on LED driver driver power factor capacitor.',
      failureRiskPercent: risk,
      actionItems: isFault ? [
        'Dispatch Field Technician with QR scanner to inspect pole junction box',
        'Replace legacy sodium ballast with smart 100W dimmable LED driver',
        'Audit surrounding line segment for illegal current tapping'
      ] : [
        'Routine cleaning of optical glass lens during next quarterly cycle',
        'Verify ESP32 MQTT gateway antenna signal strength (RSSI)',
        'Maintain automated weather-adaptive dimming schedule'
      ],
      estimatedSavingsKWh: isFault ? 420 : 110
    }
  });
});

// Firmware OTA simulation trigger
app.post('/api/ota/flash', (req, res) => {
  const { version, targetZone } = req.body;
  devices = devices.map(d => {
    if (targetZone === 'All' || d.zone === targetZone) {
      return {
        ...d,
        firmwareVersion: version || 'v2.5.0-esp32-pro',
        lastOtaUpdate: new Date().toISOString().split('T')[0]
      };
    }
    return d;
  });

  res.json({
    success: true,
    flashedVersion: version || 'v2.5.0-esp32-pro',
    affectedPoles: devices.filter(d => targetZone === 'All' || d.zone === targetZone).length
  });
});

// CSV Export endpoint
app.get('/api/reports/export', (req, res) => {
  const headers = ['ID', 'Code', 'Name', 'Zone', 'Status', 'DimmingLevel', 'PowerW', 'VoltageV', 'CurrentA', 'LampType', 'HealthScore'];
  const rows = devices.map(d => [
    d.id, d.code, `"${d.name}"`, `"${d.zone}"`, d.status, d.dimmingLevel, d.powerConsumptionW, d.voltageV, d.currentA, d.lampType, d.healthScore
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="street_light_audit_report.csv"');
  res.send(csv);
});


// Start Vite / Static Server setup
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Smart Street Light Server] Server active on http://0.0.0.0:${PORT}`);
  });
}

startServer();
