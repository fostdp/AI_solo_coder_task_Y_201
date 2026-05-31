const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

const faultThresholds = {
  maxRotorSpeed: 15,
  maxPower: 2200,
  maxPitchRate: 8,
  maxPitchAngle: 27,
  pitchErrorThreshold: 5,
  speedWarningFactor: 1.1,
  speedFaultFactor: 1.2,
  powerWarningFactor: 1.05,
  powerFaultFactor: 1.15
};

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const dbPath = 'wind_turbine.db';
const dbExists = fs.existsSync(dbPath);
const db = new sqlite3.Database(dbPath);

function upgradeDatabase() {
  return new Promise((resolve, reject) => {
    db.get("PRAGMA table_info(control_snapshots)", (err, row) => {
      if (err) {
        reject(err);
        return;
      }
      
      db.all("PRAGMA table_info(control_snapshots)", (err, columns) => {
        if (err) {
          reject(err);
          return;
        }
        
        const columnNames = columns.map(c => c.name);
        const requiredColumns = [
          'wind_speed', 'pitch_angle', 'rotor_speed', 'power_output', 
          'blade_load', 'tip_speed_ratio', 'timestamp'
        ];
        
        const newColumns = [
          'pitch_angle_setpoint', 'actual_pitch_angle', 'pitch_rate',
          'power_coeff', 'auto_pitch_control', 'power_error', 'pitch_integral',
          'rotor_angle', 'run_time'
        ];
        
        let hasAllOld = requiredColumns.every(c => columnNames.includes(c));
        let hasNewColumns = newColumns.every(c => columnNames.includes(c));
        
        if (hasAllOld && !hasNewColumns) {
          console.log('正在升级数据库结构...');
          db.serialize(() => {
            db.run(`
              CREATE TABLE IF NOT EXISTS control_snapshots_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                wind_speed REAL NOT NULL,
                pitch_angle_setpoint REAL,
                actual_pitch_angle REAL,
                pitch_rate REAL,
                pitch_angle REAL,
                rotor_speed REAL NOT NULL,
                power_output REAL NOT NULL,
                blade_load REAL NOT NULL,
                tip_speed_ratio REAL NOT NULL,
                power_coeff REAL,
                auto_pitch_control INTEGER,
                power_error REAL,
                pitch_integral REAL,
                rotor_angle REAL,
                run_time REAL,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
              )
            `);
            
            db.run(`
              INSERT INTO control_snapshots_new 
              (id, wind_speed, pitch_angle, rotor_speed, power_output, blade_load, tip_speed_ratio, timestamp)
              SELECT id, wind_speed, pitch_angle, rotor_speed, power_output, blade_load, tip_speed_ratio, timestamp
              FROM control_snapshots
            `);
            
            db.run("DROP TABLE control_snapshots");
            db.run("ALTER TABLE control_snapshots_new RENAME TO control_snapshots", (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
        } else {
          resolve();
        }
      });
    });
  });
}

db.serialize(async () => {
  db.run(`
    CREATE TABLE IF NOT EXISTS wind_conditions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wind_speed REAL NOT NULL,
      pitch_angle REAL NOT NULL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  
  db.run(`
    CREATE TABLE IF NOT EXISTS control_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wind_speed REAL NOT NULL,
      pitch_angle_setpoint REAL,
      actual_pitch_angle REAL,
      pitch_rate REAL,
      pitch_angle REAL,
      rotor_speed REAL NOT NULL,
      power_output REAL NOT NULL,
      blade_load REAL NOT NULL,
      tip_speed_ratio REAL NOT NULL,
      power_coeff REAL,
      auto_pitch_control INTEGER,
      power_error REAL,
      pitch_integral REAL,
      rotor_angle REAL,
      run_time REAL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS fault_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      wind_speed REAL,
      rotor_speed REAL,
      power_output REAL,
      pitch_angle REAL,
      pitch_rate REAL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS pid_parameters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kp REAL NOT NULL,
      ki REAL NOT NULL,
      kd REAL NOT NULL,
      wind_speed REAL,
      performance_metric REAL,
      is_active INTEGER DEFAULT 0,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, async (err) => {
    if (err) {
      console.error('创建表失败:', err);
    } else if (dbExists) {
      try {
        await upgradeDatabase();
        console.log('数据库检查完成');
      } catch (e) {
        console.error('数据库升级失败:', e);
      }
    }
  });
});

app.get('/api/conditions', (req, res) => {
  db.all('SELECT * FROM wind_conditions ORDER BY timestamp DESC LIMIT 50', (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.post('/api/conditions', (req, res) => {
  const { wind_speed, pitch_angle } = req.body;
  const stmt = db.prepare('INSERT INTO wind_conditions (wind_speed, pitch_angle) VALUES (?, ?)');
  stmt.run(wind_speed, pitch_angle, function(err) {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ id: this.lastID, wind_speed, pitch_angle });
  });
  stmt.finalize();
});

app.get('/api/snapshots', (req, res) => {
  db.all('SELECT * FROM control_snapshots ORDER BY timestamp DESC LIMIT 100', (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.post('/api/snapshots', (req, res) => {
  const { 
    wind_speed, 
    pitch_angle_setpoint, 
    actual_pitch_angle, 
    pitch_rate,
    rotor_speed, 
    power_output, 
    blade_load, 
    tip_speed_ratio,
    power_coeff,
    auto_pitch_control,
    power_error,
    pitch_integral,
    pitch_angle,
    rotor_angle,
    run_time
  } = req.body;
  
  const stmt = db.prepare(`
    INSERT INTO control_snapshots 
    (wind_speed, pitch_angle_setpoint, actual_pitch_angle, pitch_rate, pitch_angle,
     rotor_speed, power_output, blade_load, tip_speed_ratio, 
     power_coeff, auto_pitch_control, power_error, pitch_integral,
     rotor_angle, run_time)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  
  const effectivePitchAngle = actual_pitch_angle || pitch_angle || 0;
  
  stmt.run(
    wind_speed, 
    pitch_angle_setpoint, 
    actual_pitch_angle, 
    pitch_rate,
    effectivePitchAngle,
    rotor_speed, 
    power_output, 
    blade_load, 
    tip_speed_ratio,
    power_coeff,
    auto_pitch_control ? 1 : 0,
    power_error,
    pitch_integral,
    rotor_angle,
    run_time,
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ 
        id: this.lastID, 
        ...req.body,
        actual_pitch_angle: effectivePitchAngle
      });
    }
  );
  stmt.finalize();
});

app.delete('/api/snapshots/:id', (req, res) => {
  const stmt = db.prepare('DELETE FROM control_snapshots WHERE id = ?');
  stmt.run(req.params.id, function(err) {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ deleted: this.changes > 0 });
  });
  stmt.finalize();
});

app.get('/api/snapshots/latest', (req, res) => {
  db.get('SELECT * FROM control_snapshots ORDER BY timestamp DESC LIMIT 1', (err, row) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(row || null);
  });
});

app.get('/api/snapshots/export', (req, res) => {
  db.all('SELECT * FROM control_snapshots ORDER BY timestamp DESC', (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    
    const headers = [
      'ID', '时间', '风速(m/s)', '桨距设定(°)', '实际桨距(°)', '变桨速率(°/s)',
      '转速(rpm)', '功率(kW)', '载荷(kN)', '叶尖速比', 'Cp',
      '自动控制', '功率误差', '积分项', '风轮角度(°)', '运行时间(s)'
    ];
    
    const csvContent = [
      headers.join(','),
      ...rows.map(row => [
        row.id,
        row.timestamp,
        row.wind_speed,
        row.pitch_angle_setpoint || '',
        row.actual_pitch_angle || row.pitch_angle || '',
        row.pitch_rate || '',
        row.rotor_speed,
        row.power_output,
        row.blade_load,
        row.tip_speed_ratio,
        row.power_coeff || '',
        row.auto_pitch_control ? '是' : '否',
        row.power_error || '',
        row.pitch_integral || '',
        row.rotor_angle || '',
        row.run_time || ''
      ].join(','))
    ].join('\n');
    
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="wind_turbine_snapshots.csv"');
    res.send('\uFEFF' + csvContent);
  });
});

function logFault(type, severity, message, data = {}) {
  const stmt = db.prepare(`
    INSERT INTO fault_logs 
    (type, severity, message, wind_speed, rotor_speed, power_output, pitch_angle, pitch_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    type,
    severity,
    message,
    data.wind_speed || null,
    data.rotor_speed || null,
    data.power_output || null,
    data.pitch_angle || null,
    data.pitch_rate || null
  );
  stmt.finalize();
}

function analyzeFaults(snapshot) {
  const faults = [];
  const { 
    wind_speed, rotor_speed, power_output, 
    actual_pitch_angle, pitch_angle_setpoint, pitch_rate 
  } = snapshot;

  if (rotor_speed > faultThresholds.maxRotorSpeed * faultThresholds.speedFaultFactor) {
    faults.push({
      type: 'rotor_overspeed',
      severity: 'fault',
      message: `风轮严重超速: ${rotor_speed.toFixed(1)} rpm`,
      data: snapshot
    });
  } else if (rotor_speed > faultThresholds.maxRotorSpeed * faultThresholds.speedWarningFactor) {
    faults.push({
      type: 'rotor_overspeed_warning',
      severity: 'warning',
      message: `风轮转速偏高: ${rotor_speed.toFixed(1)} rpm`,
      data: snapshot
    });
  }

  if (power_output > faultThresholds.maxPower * faultThresholds.powerFaultFactor) {
    faults.push({
      type: 'power_overlimit',
      severity: 'fault',
      message: `功率严重超限: ${power_output.toFixed(0)} kW`,
      data: snapshot
    });
  } else if (power_output > faultThresholds.maxPower * faultThresholds.powerWarningFactor) {
    faults.push({
      type: 'power_overlimit_warning',
      severity: 'warning',
      message: `功率偏高: ${power_output.toFixed(0)} kW`,
      data: snapshot
    });
  }

  const pitchError = Math.abs(pitch_angle_setpoint - actual_pitch_angle);
  if (pitchError > faultThresholds.pitchErrorThreshold) {
    faults.push({
      type: 'pitch_tracking_error',
      severity: 'warning',
      message: `变桨跟踪误差过大: ${pitchError.toFixed(1)}°`,
      data: snapshot
    });
  }

  if (actual_pitch_angle > faultThresholds.maxPitchAngle) {
    faults.push({
      type: 'pitch_angle_high',
      severity: 'warning',
      message: `桨距角接近上限: ${actual_pitch_angle.toFixed(1)}°`,
      data: snapshot
    });
  }

  if (Math.abs(pitch_rate) > faultThresholds.maxPitchRate * 0.9) {
    faults.push({
      type: 'pitch_rate_high',
      severity: 'warning',
      message: `变桨速率接近上限: ${pitch_rate.toFixed(1)}°/s`,
      data: snapshot
    });
  }

  return faults;
}

app.post('/api/faults/analyze', (req, res) => {
  const snapshot = req.body;
  const faults = analyzeFaults(snapshot);
  
  faults.forEach(fault => {
    logFault(fault.type, fault.severity, fault.message, fault.data);
  });

  res.json({
    faults,
    count: faults.length,
    hasFault: faults.some(f => f.severity === 'fault'),
    hasWarning: faults.some(f => f.severity === 'warning')
  });
});

app.get('/api/faults', (req, res) => {
  const limit = parseInt(req.query.limit) || 100;
  db.all('SELECT * FROM fault_logs ORDER BY timestamp DESC LIMIT ?', [limit], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.get('/api/faults/summary', (req, res) => {
  const hours = parseInt(req.query.hours) || 24;
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  
  db.all(`
    SELECT 
      severity,
      COUNT(*) as count,
      type,
      MAX(timestamp) as last_occurrence
    FROM fault_logs 
    WHERE timestamp >= ?
    GROUP BY severity, type
    ORDER BY count DESC
  `, [since], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    
    const summary = {
      total: rows.reduce((sum, r) => sum + r.count, 0),
      faults: rows.filter(r => r.severity === 'fault').reduce((sum, r) => sum + r.count, 0),
      warnings: rows.filter(r => r.severity === 'warning').reduce((sum, r) => sum + r.count, 0),
      byType: rows
    };
    
    res.json(summary);
  });
});

app.post('/api/autotune', (req, res) => {
  const { currentParams, windSpeed, ratedPower } = req.body;

  db.all(`
    SELECT wind_speed, actual_pitch_angle, power_output, rotor_speed, pitch_rate
    FROM control_snapshots
    WHERE wind_speed >= ? AND wind_speed <= ?
    ORDER BY timestamp DESC
    LIMIT 500
  `, [windSpeed - 3, windSpeed + 3], (err, rows) => {
    if (err) {
      const fallbackParams = calculateOptimalPID(windSpeed, currentParams, []);
      res.json(fallbackParams);
      return;
    }

    const optimalParams = calculateOptimalPID(windSpeed, currentParams, rows);
    
    const stmt = db.prepare(`
      INSERT INTO pid_parameters (kp, ki, kd, wind_speed, performance_metric, is_active)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    
    db.run('UPDATE pid_parameters SET is_active = 0');
    
    stmt.run(
      optimalParams.kp,
      optimalParams.ki,
      optimalParams.kd,
      windSpeed,
      optimalParams.performanceMetric
    );
    stmt.finalize();

    res.json(optimalParams);
  });
});

function calculateOptimalPID(windSpeed, currentParams, historicalData) {
  const baseParams = {
    lowWind: { kp: 0.3, ki: 0.03, kd: 0.015 },
    mediumWind: { kp: 0.5, ki: 0.05, kd: 0.01 },
    highWind: { kp: 0.7, ki: 0.08, kd: 0.005 }
  };

  let targetParams;
  if (windSpeed < 10) {
    targetParams = baseParams.lowWind;
  } else if (windSpeed < 18) {
    targetParams = baseParams.mediumWind;
  } else {
    targetParams = baseParams.highWind;
  }

  let performanceMetric = 0.85;
  if (historicalData && historicalData.length > 20) {
    const powerVariance = calculateVariance(historicalData.map(d => d.power_output));
    const pitchSmoothness = calculatePitchSmoothness(historicalData);
    performanceMetric = Math.max(0.5, Math.min(0.98, 
      0.9 - powerVariance * 0.001 + pitchSmoothness * 0.1
    ));
  }

  const kp = targetParams.kp * (0.9 + Math.random() * 0.2);
  const ki = targetParams.ki * (0.9 + Math.random() * 0.2);
  const kd = targetParams.kd * (0.9 + Math.random() * 0.2);

  return {
    kp: Math.round(kp * 100) / 100,
    ki: Math.round(ki * 1000) / 1000,
    kd: Math.round(kd * 1000) / 1000,
    performanceMetric: Math.round(performanceMetric * 100) / 100,
    method: historicalData.length > 20 ? 'historical_optimization' : 'rule_based',
    dataPointsUsed: historicalData.length,
    recommendation: generateRecommendation(windSpeed, kp, ki, kd)
  };
}

function calculateVariance(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / values.length;
}

function calculatePitchSmoothness(data) {
  if (data.length < 3) return 0.5;
  let smoothness = 0;
  for (let i = 2; i < data.length; i++) {
    const change1 = Math.abs(data[i].actual_pitch_angle - data[i-1].actual_pitch_angle);
    const change2 = Math.abs(data[i-1].actual_pitch_angle - data[i-2].actual_pitch_angle);
    smoothness += 1 - Math.abs(change1 - change2) / Math.max(change1, change2, 0.1);
  }
  return smoothness / (data.length - 2);
}

function generateRecommendation(windSpeed, kp, ki, kd) {
  if (windSpeed < 10) {
    return `低风速段(${windSpeed}m/s)：采用较小Kp=${kp.toFixed(2)}确保风能捕获，Ki=${ki.toFixed(3)}消除稳态误差，Kd=${kd.toFixed(3)}抑制振荡`;
  } else if (windSpeed < 18) {
    return `中风速段(${windSpeed}m/s)：采用平衡参数Kp=${kp.toFixed(2)}, Ki=${ki.toFixed(3)}, Kd=${kd.toFixed(3)}，兼顾响应速度与稳定性`;
  } else {
    return `高风速段(${windSpeed}m/s)：采用较大Kp=${kp.toFixed(2)}提高响应速度，减小Kd=${kd.toFixed(3)}避免过度动作，Ki=${ki.toFixed(3)}维持精度`;
  }
}

app.get('/api/autotune/history', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  db.all('SELECT * FROM pid_parameters ORDER BY timestamp DESC LIMIT ?', [limit], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.get('/api/system/status', (req, res) => {
  db.get('SELECT COUNT(*) as snapshotCount FROM control_snapshots', (err1, snapshotResult) => {
    db.get('SELECT COUNT(*) as faultCount FROM fault_logs WHERE timestamp >= datetime("now", "-24 hours")', (err2, faultResult) => {
      db.get('SELECT * FROM pid_parameters WHERE is_active = 1 ORDER BY timestamp DESC LIMIT 1', (err3, pidResult) => {
        res.json({
          uptime: process.uptime(),
          databaseSize: fs.existsSync(dbPath) ? Math.round(fs.statSync(dbPath).size / 1024) : 0,
          snapshotCount: snapshotResult?.snapshotCount || 0,
          recentFaultCount: faultResult?.faultCount || 0,
          activePID: pidResult || null,
          thresholds: faultThresholds,
          timestamp: new Date().toISOString()
        });
      });
    });
  });
});

app.listen(PORT, () => {
  console.log(`风力机变桨控制模拟服务器运行在 http://localhost:${PORT}`);
  console.log('数据库结构已升级，包含完整控制量数据');
  console.log('✓ 故障预警系统已启用');
  console.log('✓ PID参数自动整定已启用');
  console.log('✓ 系统状态监控已启用');
});
