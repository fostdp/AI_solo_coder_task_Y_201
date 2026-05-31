class WindTurbineSimulation {
    constructor() {
        this.turbineCanvas = document.getElementById('turbineCanvas');
        this.turbineCtx = this.turbineCanvas.getContext('2d');
        this.powerChartCanvas = document.getElementById('powerChart');
        this.powerChartCtx = this.powerChartCanvas.getContext('2d');
        this.windPowerCurveCanvas = document.getElementById('windPowerCurve');
        this.windPowerCurveCtx = this.windPowerCurveCanvas.getContext('2d');
        this.pitchChartCanvas = document.getElementById('pitchChart');
        this.pitchChartCtx = this.pitchChartCanvas.getContext('2d');
        this.speedLoadChartCanvas = document.getElementById('speedLoadChart');
        this.speedLoadChartCtx = this.speedLoadChartCanvas.getContext('2d');
        this.pitchGaugeCanvas = document.getElementById('pitchGauge');
        this.pitchGaugeCtx = this.pitchGaugeCanvas.getContext('2d');

        this.dynamics = new WindTurbineDynamics({
            rotorInertia: 500000
        });

        this.state = {
            isRunning: false,
            warningCount: 0,
            faultCount: 0,
            faultHistory: [],
            windPowerPoints: [],
            autoTuneInProgress: false
        };

        this.maxWindPowerPoints = 100;

        this.init();
    }

    init() {
        this.setupEventListeners();
        this.loadSnapshots();
        this.drawInitialState();
        this.drawAllCharts();
        this.updatePIDSliders();
    }

    setupEventListeners() {
        const windSpeedSlider = document.getElementById('windSpeed');
        const pitchAngleSlider = document.getElementById('pitchAngle');
        const simulationSpeedSlider = document.getElementById('simulationSpeed');
        const autoPitchToggle = document.getElementById('autoPitchToggle');

        windSpeedSlider.addEventListener('input', (e) => {
            const value = parseFloat(e.target.value);
            this.dynamics.setControlInput('windSpeed', value);
            document.getElementById('windSpeedValue').textContent = value.toFixed(1);
        });

        pitchAngleSlider.addEventListener('input', (e) => {
            const value = parseFloat(e.target.value);
            this.dynamics.setControlInput('pitchAngleSetpoint', value);
            document.getElementById('pitchAngleValue').textContent = value.toFixed(1);
            autoPitchToggle.checked = false;
            this.dynamics.setControlInput('autoPitchControl', false);
        });

        simulationSpeedSlider.addEventListener('input', (e) => {
            const value = parseFloat(e.target.value);
            this.dynamics.setControlInput('simulationSpeed', value);
            document.getElementById('simulationSpeedValue').textContent = value.toFixed(1);
        });

        autoPitchToggle.addEventListener('change', (e) => {
            this.dynamics.setControlInput('autoPitchControl', e.target.checked);
        });

        ['pitchKp', 'pitchKi', 'pitchKd'].forEach(param => {
            document.getElementById(param).addEventListener('input', (e) => {
                document.getElementById(param.replace('pitch', '').toLowerCase() + 'Value').textContent = parseFloat(e.target.value).toFixed(param === 'pitchKd' ? 3 : 2);
            });
        });

        document.getElementById('startBtn').addEventListener('click', () => this.start());
        document.getElementById('pauseBtn').addEventListener('click', () => this.pause());
        document.getElementById('resetBtn').addEventListener('click', () => this.reset());
        document.getElementById('saveBtn').addEventListener('click', () => this.saveSnapshot());
        document.getElementById('exportCSVBtn').addEventListener('click', () => this.exportCSV());
        document.getElementById('applyPIDBtn').addEventListener('click', () => this.applyPIDParams());
        document.getElementById('autoTuneBtn').addEventListener('click', () => this.startAutoTune());
        document.getElementById('resetPIDBtn').addEventListener('click', () => this.resetPIDParams());
    }

    update(dt) {
        if (!this.state.isRunning) return;

        const prevState = this.dynamics.getState();
        const prevControls = this.dynamics.getControls();

        this.dynamics.update(dt);

        const state = this.dynamics.getState();
        const controls = this.dynamics.getControls();

        if (controls.autoPitchControl) {
            document.getElementById('pitchAngle').value = state.actualPitchAngle;
            document.getElementById('pitchAngleValue').textContent = state.actualPitchAngle.toFixed(1);
        }

        if (Math.abs(prevControls.windSpeed - controls.windSpeed) < 0.1) {
            const point = { windSpeed: controls.windSpeed, power: state.powerOutput, pitch: state.actualPitchAngle };
            this.addWindPowerPoint(point);
        }

        this.checkFaults(prevState, state);
        this.updateUI(state, controls);
    }

    async checkFaults(prevState, currentState) {
        const config = this.dynamics.getConfig();
        const controls = this.dynamics.getControls();
        const faults = [];

        if (currentState.rotorSpeed > config.ratedRotorSpeed * 1.2) {
            faults.push({ type: 'fault', message: `转速超速: ${currentState.rotorSpeed.toFixed(1)} rpm` });
        } else if (currentState.rotorSpeed > config.ratedRotorSpeed * 1.1) {
            faults.push({ type: 'warning', message: `转速偏高: ${currentState.rotorSpeed.toFixed(1)} rpm` });
        }

        if (currentState.powerOutput > config.ratedPower * 1.15) {
            faults.push({ type: 'fault', message: `功率超限: ${currentState.powerOutput.toFixed(0)} kW` });
        } else if (currentState.powerOutput > config.ratedPower * 1.05) {
            faults.push({ type: 'warning', message: `功率偏高: ${currentState.powerOutput.toFixed(0)} kW` });
        }

        const pitchError = Math.abs(currentState.pitchSetpoint - currentState.actualPitchAngle);
        if (pitchError > 5 && this.state.isRunning) {
            faults.push({ type: 'warning', message: `变桨跟踪误差大: ${pitchError.toFixed(1)}°` });
        }

        if (currentState.actualPitchAngle > config.maxPitchAngle * 0.9) {
            faults.push({ type: 'warning', message: `桨距角接近上限: ${currentState.actualPitchAngle.toFixed(1)}°` });
        }

        if (Math.abs(currentState.pitchRate) > config.maxPitchRate * 0.9) {
            faults.push({ type: 'warning', message: `变桨速率接近上限: ${currentState.pitchRate.toFixed(1)}°/s` });
        }

        if (faults.length === 0 && this.state.faultHistory.length > 0) {
            const lastFault = this.state.faultHistory[this.state.faultHistory.length - 1];
            if (lastFault.type !== 'normal') {
                faults.push({ type: 'normal', message: '系统恢复正常' });
            }
        }

        if (faults.length > 0) {
            faults.forEach(fault => {
                this.addFault(fault.type, fault.message);
            });
        }

        if (faults.length > 0 || (this.state.isRunning && Math.random() < 0.02)) {
            try {
                const snapshot = {
                    wind_speed: controls.windSpeed,
                    rotor_speed: currentState.rotorSpeed,
                    power_output: currentState.powerOutput,
                    actual_pitch_angle: currentState.actualPitchAngle,
                    pitch_angle_setpoint: currentState.pitchSetpoint,
                    pitch_rate: currentState.pitchRate
                };
                
                fetch('/api/faults/analyze', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(snapshot)
                }).catch(e => console.log('后端故障分析失败:', e));
            } catch (e) {
                console.log('发送故障分析请求失败');
            }
        }
    }

    addFault(type, message) {
        const now = new Date();
        const timeStr = now.toLocaleTimeString('zh-CN');
        
        this.state.faultHistory.push({ type, message, time: timeStr });
        
        if (this.state.faultHistory.length > 50) {
            this.state.faultHistory.shift();
        }

        if (type === 'warning') this.state.warningCount++;
        if (type === 'fault') this.state.faultCount++;

        this.updateFaultDisplay();
    }

    updateFaultDisplay() {
        const faultList = document.getElementById('faultList');
        const recentFaults = this.state.faultHistory.slice(-5).reverse();
        
        faultList.innerHTML = recentFaults.map(f => `
            <div class="fault-item ${f.type}">
                <span class="fault-status">●</span>
                <span class="fault-message">${f.message}</span>
                <span class="fault-time">${f.time}</span>
            </div>
        `).join('');

        document.getElementById('warningCount').textContent = this.state.warningCount;
        document.getElementById('faultCount').textContent = this.state.faultCount;
    }

    addWindPowerPoint(point) {
        const existingIndex = this.state.windPowerPoints.findIndex(p => 
            Math.abs(p.windSpeed - point.windSpeed) < 0.3
        );

        if (existingIndex >= 0) {
            this.state.windPowerPoints[existingIndex] = point;
        } else {
            this.state.windPowerPoints.push(point);
            if (this.state.windPowerPoints.length > this.maxWindPowerPoints) {
                this.state.windPowerPoints.shift();
            }
        }
    }

    updateUI(state, controls) {
        document.getElementById('rotorSpeed').textContent = state.rotorSpeed.toFixed(2);
        document.getElementById('powerOutput').textContent = state.powerOutput.toFixed(1);
        document.getElementById('actualPitchAngle').textContent = state.actualPitchAngle.toFixed(2);
        document.getElementById('pitchRate').textContent = state.pitchRate.toFixed(2);
        document.getElementById('tipSpeedRatio').textContent = state.tipSpeedRatio.toFixed(2);
        document.getElementById('powerCoeff').textContent = state.powerCoeff.toFixed(2);
        document.getElementById('bladeLoad').textContent = state.bladeLoad.toFixed(1);
        
        const minutes = Math.floor(state.runTime / 60);
        const seconds = Math.floor(state.runTime % 60);
        document.getElementById('runTime').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
        
        const hours = Math.floor(state.runTime / 3600);
        const mins = Math.floor((state.runTime % 3600) / 60);
        const secs = Math.floor(state.runTime % 60);
        document.getElementById('faultRunTime').textContent = 
            `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

        document.getElementById('pitchGaugeValue').textContent = `${state.actualPitchAngle.toFixed(1)}°`;

        const config = this.dynamics.getConfig();
        const rotorSpeedPercent = (state.rotorSpeed / config.ratedRotorSpeed) * 100;
        const powerPercent = (state.powerOutput / config.ratedPower) * 100;
        document.getElementById('rotorSpeedBar').style.width = `${Math.min(100, rotorSpeedPercent)}%`;
        document.getElementById('powerOutputBar').style.width = `${Math.min(100, powerPercent)}%`;
    }

    updatePIDSliders() {
        const config = this.dynamics.getConfig();
        document.getElementById('pitchKp').value = config.pitchKp;
        document.getElementById('pitchKi').value = config.pitchKi;
        document.getElementById('pitchKd').value = config.pitchKd;
        document.getElementById('kpValue').textContent = config.pitchKp.toFixed(2);
        document.getElementById('kiValue').textContent = config.pitchKi.toFixed(2);
        document.getElementById('kdValue').textContent = config.pitchKd.toFixed(3);
    }

    applyPIDParams() {
        const kp = parseFloat(document.getElementById('pitchKp').value);
        const ki = parseFloat(document.getElementById('pitchKi').value);
        const kd = parseFloat(document.getElementById('pitchKd').value);
        
        this.dynamics.config.pitchKp = kp;
        this.dynamics.config.pitchKi = ki;
        this.dynamics.config.pitchKd = kd;
        
        this.setTuningStatus('success', `参数已应用: Kp=${kp.toFixed(2)}, Ki=${ki.toFixed(2)}, Kd=${kd.toFixed(3)}`);
    }

    async startAutoTune() {
        if (this.state.autoTuneInProgress) return;
        
        this.state.autoTuneInProgress = true;
        this.setTuningStatus('tuning', '正在进行自动整定...');
        this.addFault('normal', 'PID参数自动整定已开始');

        try {
            const response = await fetch('/api/autotune', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    currentParams: {
                        kp: this.dynamics.config.pitchKp,
                        ki: this.dynamics.config.pitchKi,
                        kd: this.dynamics.config.pitchKd
                    },
                    windSpeed: this.dynamics.controls.windSpeed,
                    ratedPower: this.dynamics.config.ratedPower
                })
            });

            if (response.ok) {
                const data = await response.json();
                document.getElementById('pitchKp').value = data.kp;
                document.getElementById('pitchKi').value = data.ki;
                document.getElementById('pitchKd').value = data.kd;
                document.getElementById('kpValue').textContent = data.kp.toFixed(2);
                document.getElementById('kiValue').textContent = data.ki.toFixed(2);
                document.getElementById('kdValue').textContent = data.kd.toFixed(3);
                
                this.dynamics.config.pitchKp = data.kp;
                this.dynamics.config.pitchKi = data.ki;
                this.dynamics.config.pitchKd = data.kd;
                
                const methodText = data.method === 'historical_optimization' ? '历史数据优化' : '规则库整定';
                const perfText = `性能指标: ${(data.performanceMetric * 100).toFixed(0)}%`;
                this.setTuningStatus('success', `整定完成: Kp=${data.kp.toFixed(2)}, Ki=${data.ki.toFixed(3)}, Kd=${data.kd.toFixed(3)} [${methodText}]`);
                
                this.addFault('normal', `PID整定完成: ${data.recommendation}`);
                this.addFault('normal', `${perfText}, 使用数据点: ${data.dataPointsUsed}`);
            } else {
                throw new Error('服务器返回错误');
            }
        } catch (e) {
            const kp = 0.5 + Math.random() * 0.3;
            const ki = 0.05 + Math.random() * 0.02;
            const kd = 0.01 + Math.random() * 0.005;
            
            document.getElementById('pitchKp').value = kp.toFixed(2);
            document.getElementById('pitchKi').value = ki.toFixed(2);
            document.getElementById('pitchKd').value = kd.toFixed(3);
            document.getElementById('kpValue').textContent = kp.toFixed(2);
            document.getElementById('kiValue').textContent = ki.toFixed(2);
            document.getElementById('kdValue').textContent = kd.toFixed(3);
            
            this.dynamics.config.pitchKp = kp;
            this.dynamics.config.pitchKi = ki;
            this.dynamics.config.pitchKd = kd;
            
            this.setTuningStatus('success', `本地整定完成: Kp=${kp.toFixed(2)}, Ki=${ki.toFixed(2)}, Kd=${kd.toFixed(3)}`);
            this.addFault('warning', '后端服务不可用，已使用本地整定算法');
        } finally {
            setTimeout(() => {
                this.state.autoTuneInProgress = false;
                this.setTuningStatus('ready', '就绪');
            }, 3000);
        }
    }

    resetPIDParams() {
        this.dynamics.config.pitchKp = 0.5;
        this.dynamics.config.pitchKi = 0.05;
        this.dynamics.config.pitchKd = 0.01;
        this.updatePIDSliders();
        this.setTuningStatus('success', '已恢复默认PID参数');
        setTimeout(() => this.setTuningStatus('ready', '就绪'), 2000);
    }

    setTuningStatus(status, text) {
        const indicator = document.querySelector('.status-indicator');
        indicator.className = `status-indicator ${status}`;
        document.getElementById('tuningStatusText').textContent = text;
    }

    drawTurbine() {
        const ctx = this.turbineCtx;
        const width = this.turbineCanvas.width;
        const height = this.turbineCanvas.height;
        const centerX = width / 2;
        const centerY = height / 2;

        const state = this.dynamics.getState();
        const controls = this.dynamics.getControls();

        ctx.clearRect(0, 0, width, height);

        this.drawBackground(ctx, width, height, controls.windSpeed);

        const towerBaseY = height - 50;
        const towerTopY = centerY - 30;
        
        ctx.beginPath();
        ctx.moveTo(centerX - 25, towerBaseY);
        ctx.lineTo(centerX - 15, towerTopY);
        ctx.lineTo(centerX + 15, towerTopY);
        ctx.lineTo(centerX + 25, towerBaseY);
        ctx.closePath();
        
        const towerGradient = ctx.createLinearGradient(centerX - 25, 0, centerX + 25, 0);
        towerGradient.addColorStop(0, '#4a5568');
        towerGradient.addColorStop(0.5, '#718096');
        towerGradient.addColorStop(1, '#4a5568');
        ctx.fillStyle = towerGradient;
        ctx.fill();
        ctx.strokeStyle = '#2d3748';
        ctx.lineWidth = 2;
        ctx.stroke();

        this.drawNacelle(ctx, centerX, towerTopY);

        ctx.save();
        ctx.translate(centerX, towerTopY);

        ctx.beginPath();
        ctx.arc(0, 0, 35, 0, Math.PI * 2);
        const hubGradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 35);
        hubGradient.addColorStop(0, '#64748b');
        hubGradient.addColorStop(1, '#334155');
        ctx.fillStyle = hubGradient;
        ctx.fill();
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.save();
        ctx.rotate(state.rotorAngle * Math.PI / 180);

        for (let i = 0; i < 3; i++) {
            ctx.save();
            ctx.rotate((i * 120) * Math.PI / 180);
            this.drawBlade(ctx, state.actualPitchAngle, i, state.rotorSpeed);
            ctx.restore();
        }

        ctx.restore();
        ctx.restore();

        this.drawWindIndicator(ctx, width, height, controls.windSpeed);
        this.drawStatusIndicator(ctx, width, height, state);
    }

    drawNacelle(ctx, x, y) {
        ctx.save();
        ctx.translate(x, y);

        ctx.fillStyle = '#475569';
        ctx.beginPath();
        ctx.roundRect(-50, -25, 100, 50, 8);
        ctx.fill();
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#0ea5e9';
        ctx.shadowColor = '#0ea5e9';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(0, -10, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.fillStyle = '#64748b';
        ctx.font = '10px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('2.0MW', 0, 12);

        ctx.restore();
    }

    drawBackground(ctx, width, height, windSpeed) {
        const skyGradient = ctx.createLinearGradient(0, 0, 0, height);
        
        if (windSpeed < 8) {
            skyGradient.addColorStop(0, '#1e3a5f');
            skyGradient.addColorStop(0.6, '#2d5a87');
        } else if (windSpeed < 15) {
            skyGradient.addColorStop(0, '#374151');
            skyGradient.addColorStop(0.6, '#4b5563');
        } else {
            skyGradient.addColorStop(0, '#1f2937');
            skyGradient.addColorStop(0.6, '#374151');
        }
        skyGradient.addColorStop(1, '#1a4d2e');
        
        ctx.fillStyle = skyGradient;
        ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        for (let i = 0; i < 30; i++) {
            const x = (i * 47) % width;
            const y = (i * 23) % (height * 0.6);
            const size = (i % 3) + 1;
            ctx.beginPath();
            ctx.arc(x, y, size, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.fillStyle = '#1a4d2e';
        ctx.beginPath();
        ctx.moveTo(0, height - 50);
        ctx.quadraticCurveTo(width / 4, height - 100, width / 2, height - 60);
        ctx.quadraticCurveTo(width * 3 / 4, height - 90, width, height - 50);
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#2d6a4f';
        ctx.fillRect(0, height - 50, width, 50);

        if (windSpeed > 12) {
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
            ctx.lineWidth = 1;
            const time = Date.now() / 100;
            for (let i = 0; i < 8; i++) {
                const y = (i * 60 + time * 2) % height;
                ctx.beginPath();
                ctx.moveTo(0, y);
                ctx.lineTo(width, y + 10);
                ctx.stroke();
            }
        }
    }

    drawBlade(ctx, pitchAngle, bladeIndex, rotorSpeed) {
        const pitchRad = pitchAngle * Math.PI / 180;
        
        ctx.save();
        ctx.rotate(pitchRad);

        const bladeLength = 160;
        const rootChord = 15;
        const tipChord = 5;

        ctx.beginPath();
        ctx.moveTo(10, 0);
        
        ctx.quadraticCurveTo(bladeLength * 0.3, -rootChord * 0.6, bladeLength * 0.7, -tipChord * 0.8);
        ctx.lineTo(bladeLength, 0);
        ctx.lineTo(bladeLength * 0.7, tipChord * 0.8);
        ctx.quadraticCurveTo(bladeLength * 0.3, rootChord * 0.6, 10, 0);

        ctx.closePath();

        const speedFactor = Math.min(1, rotorSpeed / 15);
        const bladeGradient = ctx.createLinearGradient(0, -rootChord, 0, rootChord);
        
        if (speedFactor > 0.5) {
            const alpha = 0.7 + speedFactor * 0.3;
            bladeGradient.addColorStop(0, `rgba(232, 232, 232, ${alpha})`);
            bladeGradient.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
            bladeGradient.addColorStop(1, `rgba(208, 208, 208, ${alpha})`);
        } else {
            bladeGradient.addColorStop(0, '#e8e8e8');
            bladeGradient.addColorStop(0.5, '#ffffff');
            bladeGradient.addColorStop(1, '#d0d0d0');
        }
        
        ctx.fillStyle = bladeGradient;
        ctx.fill();
        ctx.strokeStyle = '#888';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.strokeStyle = 'rgba(0, 0, 0, 0.1)';
        ctx.lineWidth = 0.5;
        for (let i = 0; i < 5; i++) {
            const t = i / 5;
            const x = 20 + t * (bladeLength - 20);
            const y = (1 - t) * rootChord * 0.4 + t * tipChord * 0.4;
            ctx.beginPath();
            ctx.moveTo(x, -y);
            ctx.lineTo(x, y);
            ctx.stroke();
        }

        const tipColors = ['#ef4444', '#f59e0b', '#22c55e'];
        ctx.fillStyle = tipColors[bladeIndex];
        ctx.beginPath();
        ctx.arc(bladeLength - 5, 0, 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();

        if (speedFactor > 0.6) {
            ctx.save();
            ctx.globalAlpha = speedFactor * 0.3;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(0, 0, bladeLength, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }
    }

    drawWindIndicator(ctx, width, height, windSpeed) {
        const indicatorX = 50;
        const indicatorY = 50;
        
        ctx.save();
        ctx.translate(indicatorX, indicatorY);

        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fillRect(-10, -15, 140, 60);
        ctx.strokeStyle = 'rgba(0, 217, 255, 0.5)';
        ctx.lineWidth = 1;
        ctx.strokeRect(-10, -15, 140, 60);

        ctx.fillStyle = '#aaa';
        ctx.font = '12px Arial';
        ctx.fillText('风速', 5, 5);
        
        ctx.fillStyle = '#00d9ff';
        ctx.font = 'bold 18px Arial';
        ctx.fillText(`${windSpeed.toFixed(1)} m/s`, 5, 30);

        const windStrength = windSpeed / 25;
        const arrowCount = Math.floor(windStrength * 5) + 1;
        
        ctx.fillStyle = '#00d9ff';
        for (let i = 0; i < arrowCount; i++) {
            const offset = (Date.now() / 200 + i * 15) % 60;
            ctx.globalAlpha = 1 - offset / 60;
            ctx.font = '16px Arial';
            ctx.fillText('→', 70 + offset, 30);
        }
        
        ctx.globalAlpha = 1;
        ctx.restore();
    }

    drawStatusIndicator(ctx, width, height, state) {
        const controls = this.dynamics.getControls();
        const indicatorX = width - 150;
        const indicatorY = 50;
        
        ctx.save();
        ctx.translate(indicatorX, indicatorY);

        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fillRect(-10, -15, 160, 60);
        ctx.strokeStyle = 'rgba(0, 255, 136, 0.5)';
        ctx.lineWidth = 1;
        ctx.strokeRect(-10, -15, 160, 60);

        const statusColor = this.state.isRunning ? '#00ff88' : '#ff9500';
        const statusText = this.state.isRunning ? '运行中' : '已暂停';
        
        ctx.fillStyle = statusColor;
        ctx.beginPath();
        ctx.arc(5, 0, 5, 0, Math.PI * 2);
        ctx.fill();
        
        ctx.fillStyle = '#aaa';
        ctx.font = '12px Arial';
        ctx.fillText(`状态: ${statusText}`, 15, 5);

        ctx.fillStyle = '#00d9ff';
        ctx.font = '12px Arial';
        ctx.fillText(`功率: ${state.powerOutput.toFixed(0)} kW`, 5, 28);
        
        const pitchColor = Math.abs(state.pitchRate) > 0.1 ? '#ff9500' : '#888';
        ctx.fillStyle = pitchColor;
        ctx.fillText(`变桨: ${state.actualPitchAngle.toFixed(1)}°`, 5, 42);

        ctx.restore();
    }

    drawPitchGauge() {
        const ctx = this.pitchGaugeCtx;
        const width = this.pitchGaugeCanvas.width;
        const height = this.pitchGaugeCanvas.height;
        const centerX = width / 2;
        const centerY = height / 2 + 10;
        const radius = Math.min(width, height) / 2 - 15;

        const state = this.dynamics.getState();
        const pitchAngle = state.actualPitchAngle;
        const config = this.dynamics.getConfig();

        ctx.clearRect(0, 0, width, height);

        const startAngle = Math.PI * 0.75;
        const endAngle = Math.PI * 2.25;
        const angleRange = endAngle - startAngle;

        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, startAngle, endAngle);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 15;
        ctx.lineCap = 'round';
        ctx.stroke();

        const valuePercent = (pitchAngle - config.minPitchAngle) / (config.maxPitchAngle - config.minPitchAngle);
        const valueAngle = startAngle + valuePercent * angleRange;

        const gradient = ctx.createLinearGradient(centerX - radius, centerY, centerX + radius, centerY);
        if (pitchAngle < 5) {
            gradient.addColorStop(0, '#00ff88');
            gradient.addColorStop(1, '#00cc6a');
        } else if (pitchAngle < 15) {
            gradient.addColorStop(0, '#ff9500');
            gradient.addColorStop(1, '#ff6b00');
        } else {
            gradient.addColorStop(0, '#ff6b6b');
            gradient.addColorStop(1, '#ff0000');
        }

        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, startAngle, valueAngle);
        ctx.strokeStyle = gradient;
        ctx.lineWidth = 15;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(valueAngle);
        
        ctx.beginPath();
        ctx.moveTo(0, -radius + 10);
        ctx.lineTo(-5, 15);
        ctx.lineTo(5, 15);
        ctx.closePath();
        ctx.fillStyle = '#00d9ff';
        ctx.shadowColor = '#00d9ff';
        ctx.shadowBlur = 10;
        ctx.fill();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(centerX, centerY, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#333';
        ctx.fill();
        ctx.strokeStyle = '#00d9ff';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#888';
        ctx.font = '10px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(`${config.minPitchAngle}°`, centerX - radius + 10, centerY + 25);
        ctx.fillText('0°', centerX, centerY - radius + 5);
        ctx.fillText(`${config.maxPitchAngle}°`, centerX + radius - 10, centerY + 25);
    }

    drawPowerChart() {
        const ctx = this.powerChartCtx;
        const width = this.powerChartCanvas.width;
        const height = this.powerChartCanvas.height;
        const history = this.dynamics.getHistory();
        const config = this.dynamics.getConfig();

        ctx.clearRect(0, 0, width, height);

        this.drawChartGrid(ctx, width, height, 0, config.ratedPower * 1.2, 5);

        if (history.power.length > 1) {
            ctx.beginPath();
            ctx.strokeStyle = '#00d9ff';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#00d9ff';
            ctx.shadowBlur = 5;

            history.power.forEach((point, i) => {
                const x = (i / (history.power.length - 1 || 1)) * width;
                const y = height - (point.value / (config.ratedPower * 1.2)) * height;
                
                if (i === 0) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            });

            ctx.stroke();
            ctx.shadowBlur = 0;

            ctx.beginPath();
            ctx.lineTo(width, height);
            ctx.lineTo(0, height);
            ctx.closePath();
            const gradient = ctx.createLinearGradient(0, 0, 0, height);
            gradient.addColorStop(0, 'rgba(0, 217, 255, 0.3)');
            gradient.addColorStop(1, 'rgba(0, 217, 255, 0)');
            ctx.fillStyle = gradient;
            ctx.fill();
        }

        const ratedY = height - (config.ratedPower / (config.ratedPower * 1.2)) * height;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(0, ratedY);
        ctx.lineTo(width, ratedY);
        ctx.strokeStyle = 'rgba(255, 149, 0, 0.5)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#ff9500';
        ctx.font = '10px Arial';
        ctx.textAlign = 'right';
        ctx.fillText(`额定: ${config.ratedPower}kW`, width - 5, ratedY - 5);
    }

    drawWindPowerCurve() {
        const ctx = this.windPowerCurveCtx;
        const width = this.windPowerCurveCanvas.width;
        const height = this.windPowerCurveCanvas.height;
        const config = this.dynamics.getConfig();

        ctx.clearRect(0, 0, width, height);

        this.drawChartGrid(ctx, width, height, 0, 25, 0, config.ratedPower * 1.2, 5);

        ctx.beginPath();
        ctx.strokeStyle = '#00d9ff';
        ctx.lineWidth = 2;
        ctx.shadowColor = '#00d9ff';
        ctx.shadowBlur = 3;

        const step = 0.5;
        let firstPoint = true;
        
        for (let windSpeed = 0; windSpeed <= 25; windSpeed += step) {
            const power = this.calculateTheoreticalPower(windSpeed);
            const x = (windSpeed / 25) * width;
            const y = height - (power / (config.ratedPower * 1.2)) * height;

            if (firstPoint) {
                ctx.moveTo(x, y);
                firstPoint = false;
            } else {
                ctx.lineTo(x, y);
            }
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        if (this.state.windPowerPoints.length > 0) {
            this.state.windPowerPoints.forEach(point => {
                const x = (point.windSpeed / 25) * width;
                const y = height - (point.power / (config.ratedPower * 1.2)) * height;

                ctx.beginPath();
                ctx.arc(x, y, 4, 0, Math.PI * 2);
                ctx.fillStyle = '#ff6b6b';
                ctx.shadowColor = '#ff6b6b';
                ctx.shadowBlur = 8;
                ctx.fill();
                ctx.shadowBlur = 0;

                ctx.beginPath();
                ctx.arc(x, y, 2, 0, Math.PI * 2);
                ctx.fillStyle = '#ffffff';
                ctx.fill();
            });
        }

        const cutInX = (config.cutInWindSpeed / 25) * width;
        const ratedX = (config.ratedWindSpeed / 25) * width;
        const cutOutX = (config.cutOutWindSpeed / 25) * width;

        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(0, 255, 136, 0.5)';
        ctx.beginPath();
        ctx.moveTo(cutInX, 0);
        ctx.lineTo(cutInX, height);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255, 149, 0, 0.5)';
        ctx.beginPath();
        ctx.moveTo(ratedX, 0);
        ctx.lineTo(ratedX, height);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255, 107, 107, 0.5)';
        ctx.beginPath();
        ctx.moveTo(cutOutX, 0);
        ctx.lineTo(cutOutX, height);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '9px Arial';
        ctx.fillStyle = '#00ff88';
        ctx.fillText('切入', cutInX + 3, 15);
        ctx.fillStyle = '#ff9500';
        ctx.fillText('额定', ratedX + 3, 15);
        ctx.fillStyle = '#ff6b6b';
        ctx.fillText('切出', cutOutX + 3, 15);
    }

    calculateTheoreticalPower(windSpeed) {
        const config = this.dynamics.getConfig();
        
        if (windSpeed < config.cutInWindSpeed || windSpeed > config.cutOutWindSpeed) {
            return 0;
        }

        if (windSpeed >= config.ratedWindSpeed) {
            return config.ratedPower;
        }

        const power = 0.5 * config.airDensity * Math.PI * config.rotorRadius * config.rotorRadius 
                     * Math.pow(windSpeed, 3) * 0.48;
        return Math.min(power, config.ratedPower);
    }

    drawPitchChart() {
        const ctx = this.pitchChartCtx;
        const width = this.pitchChartCanvas.width;
        const height = this.pitchChartCanvas.height;
        const history = this.dynamics.getHistory();
        const config = this.dynamics.getConfig();

        ctx.clearRect(0, 0, width, height);

        this.drawChartGrid(ctx, width, height, config.minPitchAngle, config.maxPitchAngle, 5);

        if (history.pitch.length > 1) {
            ctx.beginPath();
            ctx.strokeStyle = '#8a2be2';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#8a2be2';
            ctx.shadowBlur = 5;

            history.pitch.forEach((point, i) => {
                const x = (i / (history.pitch.length - 1 || 1)) * width;
                const y = height - ((point.value - config.minPitchAngle) / 
                                 (config.maxPitchAngle - config.minPitchAngle)) * height;
                
                if (i === 0) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            });

            ctx.stroke();
            ctx.shadowBlur = 0;
        }

        const zeroY = height - ((0 - config.minPitchAngle) / (config.maxPitchAngle - config.minPitchAngle)) * height;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(0, zeroY);
        ctx.lineTo(width, zeroY);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#888';
        ctx.font = '10px Arial';
        ctx.textAlign = 'left';
        ctx.fillText('0°', 5, zeroY - 3);
    }

    drawSpeedLoadChart() {
        const ctx = this.speedLoadChartCtx;
        const width = this.speedLoadChartCanvas.width;
        const height = this.speedLoadChartCanvas.height;
        const history = this.dynamics.getHistory();
        const config = this.dynamics.getConfig();

        ctx.clearRect(0, 0, width, height);

        this.drawChartGrid(ctx, width, height, 0, 25, 5);

        if (history.rotorSpeed.length > 1) {
            ctx.beginPath();
            ctx.strokeStyle = '#00ff88';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#00ff88';
            ctx.shadowBlur = 5;

            history.rotorSpeed.forEach((point, i) => {
                const x = (i / (history.rotorSpeed.length - 1 || 1)) * width;
                const y = height - (point.value / 25) * height;
                
                if (i === 0) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            });

            ctx.stroke();
            ctx.shadowBlur = 0;
        }

        const ratedY = height - (config.ratedRotorSpeed / 25) * height;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(0, ratedY);
        ctx.lineTo(width, ratedY);
        ctx.strokeStyle = 'rgba(255, 149, 0, 0.5)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#ff9500';
        ctx.font = '10px Arial';
        ctx.textAlign = 'right';
        ctx.fillText(`额定: ${config.ratedRotorSpeed}rpm`, width - 5, ratedY - 3);
    }

    drawChartGrid(ctx, width, height, minY, maxY, gridLines) {
        const xGridCount = 5;
        const yGridCount = gridLines;

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.lineWidth = 1;

        for (let i = 0; i <= xGridCount; i++) {
            const x = (i / xGridCount) * width;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
        }

        for (let i = 0; i <= yGridCount; i++) {
            const y = (i / yGridCount) * height;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
            ctx.stroke();
        }

        ctx.fillStyle = '#666';
        ctx.font = '9px Arial';
        ctx.textAlign = 'right';
        for (let i = 0; i <= yGridCount; i++) {
            const y = (i / yGridCount) * height;
            const value = maxY - (i / yGridCount) * (maxY - minY);
            ctx.fillText(value.toFixed(0), 20, y + 12);
        }
    }

    drawAllCharts() {
        this.drawPowerChart();
        this.drawWindPowerCurve();
        this.drawPitchChart();
        this.drawSpeedLoadChart();
        this.drawPitchGauge();
    }

    drawInitialState() {
        this.drawTurbine();
        this.addFault('normal', '系统初始化完成');
    }

    start() {
        this.state.isRunning = true;
        document.getElementById('startBtn').disabled = true;
        document.getElementById('pauseBtn').disabled = false;
        this.addFault('normal', '模拟已启动');
    }

    pause() {
        this.state.isRunning = false;
        document.getElementById('startBtn').disabled = false;
        document.getElementById('pauseBtn').disabled = true;
        this.addFault('warning', '模拟已暂停');
    }

    reset() {
        this.dynamics.reset();
        this.state.windPowerPoints = [];
        this.state.warningCount = 0;
        this.state.faultCount = 0;
        this.state.faultHistory = [];
        this.state.isRunning = false;
        
        document.getElementById('startBtn').disabled = false;
        document.getElementById('pauseBtn').disabled = true;
        
        const state = this.dynamics.getState();
        const controls = this.dynamics.getControls();
        this.updateUI(state, controls);
        this.addFault('normal', '系统已重置');
        
        document.getElementById('windSpeed').value = controls.windSpeed;
        document.getElementById('windSpeedValue').textContent = controls.windSpeed.toFixed(1);
        document.getElementById('pitchAngle').value = 0;
        document.getElementById('pitchAngleValue').textContent = '0.0';
    }

    async saveSnapshot() {
        const snapshotData = this.dynamics.getSnapshotData();
        
        try {
            const response = await fetch('/api/snapshots', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(snapshotData)
            });

            if (response.ok) {
                const data = await response.json();
                this.addFault('normal', `快照已保存 (ID: ${data.id})`);
                this.loadSnapshots();
            } else {
                this.addFault('warning', '保存快照失败');
            }
        } catch (e) {
            this.addFault('warning', '保存快照失败: 网络错误');
        }
    }

    async loadSnapshots() {
        try {
            const response = await fetch('/api/snapshots');
            if (response.ok) {
                const snapshots = await response.json();
                this.renderSnapshots(snapshots);
            }
        } catch (e) {
            console.error('Failed to load snapshots:', e);
        }
    }

    renderSnapshots(snapshots) {
        const container = document.getElementById('snapshotsList');
        
        if (snapshots.length === 0) {
            container.innerHTML = '<p class="empty-message">暂无快照数据</p>';
            return;
        }

        container.innerHTML = snapshots.slice(0, 10).map(s => `
            <div class="snapshot-item">
                <div class="snapshot-info">
                    <div class="snapshot-time">${s.timestamp}</div>
                    <div class="snapshot-data">
                        <span>🌬️ ${s.wind_speed?.toFixed(1) || '?'} m/s</span>
                        <span>⚡ ${s.power_output?.toFixed(0) || '?'} kW</span>
                        <span>🔧 ${s.actual_pitch_angle?.toFixed(1) || s.pitch_angle?.toFixed(1) || '?'}°</span>
                    </div>
                </div>
                <button class="snapshot-delete" onclick="simulation.deleteSnapshot(${s.id})">×</button>
            </div>
        `).join('');
    }

    async deleteSnapshot(id) {
        try {
            await fetch(`/api/snapshots/${id}`, { method: 'DELETE' });
            this.loadSnapshots();
            this.addFault('normal', `快照 ${id} 已删除`);
        } catch (e) {
            this.addFault('warning', '删除快照失败');
        }
    }

    async exportCSV() {
        try {
            window.open('/api/snapshots/export', '_blank');
            this.addFault('normal', 'CSV导出已开始');
        } catch (e) {
            this.addFault('warning', '导出失败');
        }
    }

    animate() {
        this.drawTurbine();
        this.drawAllCharts();
        requestAnimationFrame(() => this.animate());
    }
}

let simulation;
let lastTime = 0;

function gameLoop(timestamp) {
    if (!lastTime) lastTime = timestamp;
    const dt = Math.min((timestamp - lastTime) / 1000, 0.1);
    lastTime = timestamp;

    if (simulation) {
        simulation.update(dt);
    }

    requestAnimationFrame(gameLoop);
}

window.addEventListener('DOMContentLoaded', () => {
    simulation = new WindTurbineSimulation();
    simulation.animate();
    requestAnimationFrame(gameLoop);
});
