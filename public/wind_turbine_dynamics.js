class WindTurbineDynamics {
    constructor(config = {}) {
        this.config = {
            ...WindTurbineDynamics.getDefaultConfig(),
            ...config
        };

        this.state = {
            rotorAngle: 0,
            rotorSpeed: 0,
            powerOutput: 0,
            bladeLoad: 0,
            tipSpeedRatio: 0,
            powerCoeff: 0,
            actualPitchAngle: 0,
            pitchRate: 0,
            pitchSetpoint: 0,
            runTime: 0
        };

        this.controls = {
            windSpeed: 10,
            pitchAngleSetpoint: 0,
            autoPitchControl: true,
            simulationSpeed: 1
        };

        this.controllerState = {
            pitchIntegral: 0,
            pitchErrorHistory: []
        };

        this.history = {
            power: [],
            pitch: [],
            rotorSpeed: [],
            windSpeed: []
        };

        this.maxHistoryLength = 200;
        this._pitchResetPending = false;
    }

    static getDefaultConfig() {
        return {
            rotorRadius: 40,
            hubHeight: 120,
            ratedPower: 2000,
            ratedWindSpeed: 12,
            ratedRotorSpeed: 15,
            cutInWindSpeed: 3,
            cutOutWindSpeed: 25,
            airDensity: 1.225,
            rotorInertia: 5000000,
            gearRatio: 100,
            optimalTipSpeedRatio: 8,
            pitchActuatorTimeConstant: 2.0,
            maxPitchRate: 8.0,
            pitchKp: 0.5,
            pitchKi: 0.05,
            pitchKd: 0.01,
            minPitchAngle: -5,
            maxPitchAngle: 30,
            powerFilterTimeConstant: 0.5,
            ratedTorque: 1200000
        };
    }

    setControlInput(type, value) {
        if (this.controls.hasOwnProperty(type)) {
            this.controls[type] = value;
            
            if (type === 'pitchAngleSetpoint') {
                this.controls.autoPitchControl = false;
            }
        }
        return this;
    }

    getState() {
        return { ...this.state };
    }

    getControls() {
        return { ...this.controls };
    }

    getConfig() {
        return { ...this.config };
    }

    getFullState() {
        return {
            state: { ...this.state },
            controls: { ...this.controls },
            config: { ...this.config },
            controller: {
                pitchIntegral: this.controllerState.pitchIntegral,
                pitchError: this.controllerState.pitchErrorHistory.length > 0 
                    ? this.controllerState.pitchErrorHistory[this.controllerState.pitchErrorHistory.length - 1] 
                    : 0
            }
        };
    }

    getHistory() {
        return {
            power: [...this.history.power],
            pitch: [...this.history.pitch],
            rotorSpeed: [...this.history.rotorSpeed],
            windSpeed: [...this.history.windSpeed]
        };
    }

    reset() {
        this.state = {
            rotorAngle: 0,
            rotorSpeed: 8,
            powerOutput: 500,
            bladeLoad: 0,
            tipSpeedRatio: 0,
            powerCoeff: 0,
            actualPitchAngle: 0,
            pitchRate: 0,
            pitchSetpoint: 0,
            runTime: 0
        };

        this.controls = {
            windSpeed: 10,
            pitchAngleSetpoint: 0,
            autoPitchControl: true,
            simulationSpeed: 1
        };

        this.controllerState = {
            pitchIntegral: 0,
            pitchErrorHistory: []
        };

        this.history = {
            power: [],
            pitch: [],
            rotorSpeed: [],
            windSpeed: []
        };

        this._pitchResetPending = true;

        return this;
    }

    calculatePowerCoeff(tipSpeedRatio, pitchAngle) {
        const beta = pitchAngle;
        const lambda = tipSpeedRatio;
        
        if (lambda <= 0) return 0;
        
        const lambda_i = 1 / (1 / (lambda + 0.08 * beta) - 0.035 / (Math.pow(beta, 3) + 1));
        const cp = 0.5176 * (116 / lambda_i - 0.4 * beta - 5) * Math.exp(-21 / lambda_i) + 0.0068 * lambda;
        
        return Math.max(0, Math.min(0.48, cp));
    }

    calculateThrustCoeff(tipSpeedRatio, pitchAngle) {
        const lambda = tipSpeedRatio;
        const beta = pitchAngle;
        
        if (lambda <= 0) return 0;
        
        let ct = 0.8 * (1 - Math.exp(-0.1 * lambda));
        ct *= (1 - 0.01 * beta);
        
        return Math.max(0, Math.min(1.0, ct));
    }

    aerodynamicsModel() {
        const { windSpeed } = this.controls;
        const { rotorRadius, airDensity, ratedPower, cutInWindSpeed, cutOutWindSpeed } = this.config;
        const effectivePitchAngle = this.state.actualPitchAngle;
        
        if (windSpeed < cutInWindSpeed || windSpeed > cutOutWindSpeed) {
            return { power: 0, thrust: 0, cp: 0, ct: 0, windPower: 0 };
        }

        const tipSpeed = this.state.rotorSpeed * (Math.PI / 30) * rotorRadius;
        const tipSpeedRatio = windSpeed > 0 ? tipSpeed / windSpeed : 0;
        
        this.state.tipSpeedRatio = tipSpeedRatio;
        
        const cp = this.calculatePowerCoeff(tipSpeedRatio, effectivePitchAngle);
        const ct = this.calculateThrustCoeff(tipSpeedRatio, effectivePitchAngle);
        
        this.state.powerCoeff = cp;

        const sweptArea = Math.PI * rotorRadius * rotorRadius;
        const windPower = 0.5 * airDensity * sweptArea * Math.pow(windSpeed, 3) / 1000;
        
        let power = windPower * cp;
        power = Math.min(power, ratedPower * 1.1);

        const thrust = 0.5 * airDensity * sweptArea * windSpeed * windSpeed * ct / 1000;

        return { power, thrust, cp, ct, windPower };
    }

    pitchController(dt) {
        if (!this.controls.autoPitchControl) {
            return this.controls.pitchAngleSetpoint;
        }

        const { ratedPower, ratedWindSpeed, pitchKp, pitchKi, pitchKd, ratedRotorSpeed, cutInWindSpeed } = this.config;
        const powerError = this.state.powerOutput - ratedPower * 0.98;
        const speedError = this.state.rotorSpeed - ratedRotorSpeed;

        let pitchSetpoint = 0;
        
        const combinedError = Math.max(powerError / ratedPower, speedError / ratedRotorSpeed);
        const windSpeedFactor = Math.max(0, (this.controls.windSpeed - ratedWindSpeed) / 10);
        
        const aboveRatedWind = this.controls.windSpeed >= ratedWindSpeed - 1.0;
        const hasSignificantError = combinedError > 0.05;
        
        if (aboveRatedWind && hasSignificantError) {
            this.controllerState.pitchIntegral += combinedError * dt;
            this.controllerState.pitchIntegral = Math.max(0, Math.min(100, this.controllerState.pitchIntegral));
            
            this.controllerState.pitchErrorHistory.push(combinedError);
            if (this.controllerState.pitchErrorHistory.length > 10) {
                this.controllerState.pitchErrorHistory.shift();
            }
            
            const errorDerivative = this.controllerState.pitchErrorHistory.length >= 2
                ? (this.controllerState.pitchErrorHistory[this.controllerState.pitchErrorHistory.length - 1] - 
                   this.controllerState.pitchErrorHistory[this.controllerState.pitchErrorHistory.length - 2]) / dt
                : 0;
            
            pitchSetpoint = pitchKp * Math.max(0, combinedError) + 
                           pitchKi * this.controllerState.pitchIntegral +
                           pitchKd * errorDerivative +
                           windSpeedFactor * 2;
            
            pitchSetpoint = Math.max(0, Math.min(this.config.maxPitchAngle, pitchSetpoint));
        } else {
            this.controllerState.pitchIntegral = 0;
            this.controllerState.pitchErrorHistory = [];
            pitchSetpoint = 0;
        }

        this.state.pitchSetpoint = pitchSetpoint;
        return pitchSetpoint;
    }

    pitchActuatorModel(dt, targetPitch) {
        const { pitchActuatorTimeConstant, maxPitchRate, minPitchAngle, maxPitchAngle } = this.config;
        
        if (this._pitchResetPending) {
            this.state.actualPitchAngle = 0;
            this.state.pitchSetpoint = 0;
            this.state.pitchRate = 0;
            this._pitchResetPending = false;
            return {
                targetPitch: 0,
                actualPitch: 0,
                pitchRate: 0,
                pitchError: 0
            };
        }
        
        const pitchError = targetPitch - this.state.actualPitchAngle;
        
        const maxPitchChange = maxPitchRate * dt;
        let pitchChange = pitchError * (dt / pitchActuatorTimeConstant);
        
        pitchChange = Math.max(-maxPitchChange, Math.min(maxPitchChange, pitchChange));
        
        const previousPitch = this.state.actualPitchAngle;
        this.state.actualPitchAngle += pitchChange;
        this.state.actualPitchAngle = Math.max(minPitchAngle, Math.min(maxPitchAngle, this.state.actualPitchAngle));
        this.state.pitchRate = (this.state.actualPitchAngle - previousPitch) / dt;

        return {
            targetPitch,
            actualPitch: this.state.actualPitchAngle,
            pitchRate: this.state.pitchRate,
            pitchError
        };
    }

    driveTrainModel(dt, mechanicalPower) {
        const { rotorInertia, ratedWindSpeed, ratedRotorSpeed } = this.config;

        const angularVelocity = this.state.rotorSpeed * Math.PI / 30;
        const torque = angularVelocity > 0.1 ? (mechanicalPower * 1000) / angularVelocity : 0;
        const angularAcceleration = torque / rotorInertia;
        
        this.state.rotorSpeed += angularAcceleration * dt * (30 / Math.PI);

        if (this.controls.windSpeed > ratedWindSpeed) {
            const speedError = this.state.rotorSpeed - ratedRotorSpeed;
            if (speedError > 1) {
                this.state.rotorSpeed -= speedError * dt * 0.5;
            }
        }

        this.state.rotorSpeed = Math.max(0, Math.min(25, this.state.rotorSpeed));

        return { torque, angularAcceleration };
    }

    structuralModel(dt, thrust) {
        const { rotorRadius } = this.config;
        this.state.bladeLoad = thrust * 3;
        
        return {
            bladeLoad: this.state.bladeLoad,
            rootBendingMoment: thrust * rotorRadius
        };
    }

    update(dt) {
        dt *= this.controls.simulationSpeed;

        const targetPitch = this.pitchController(dt);
        const pitchInfo = this.pitchActuatorModel(dt, targetPitch);
        const aero = this.aerodynamicsModel();
        const driveTrain = this.driveTrainModel(dt, aero.power);
        const structural = this.structuralModel(dt, aero.thrust);

        const { powerFilterTimeConstant, ratedPower } = this.config;
        const filterAlpha = dt / (powerFilterTimeConstant + dt);
        this.state.powerOutput = this.state.powerOutput * (1 - filterAlpha) + aero.power * filterAlpha;
        this.state.powerOutput = Math.min(this.state.powerOutput, ratedPower * 1.1);

        this.state.rotorAngle += this.state.rotorSpeed * 6 * dt;
        this.state.rotorAngle %= 360;

        this.state.runTime += dt;

        this.history.power.push({ time: this.state.runTime, value: this.state.powerOutput });
        this.history.pitch.push({ time: this.state.runTime, value: this.state.actualPitchAngle });
        this.history.rotorSpeed.push({ time: this.state.runTime, value: this.state.rotorSpeed });
        this.history.windSpeed.push({ time: this.state.runTime, value: this.controls.windSpeed });

        if (this.history.power.length > this.maxHistoryLength) {
            this.history.power.shift();
            this.history.pitch.shift();
            this.history.rotorSpeed.shift();
            this.history.windSpeed.shift();
        }

        return {
            ...this.state,
            ...pitchInfo,
            ...aero,
            ...driveTrain,
            ...structural
        };
    }

    getSnapshotData() {
        return {
            wind_speed: this.controls.windSpeed,
            pitch_angle_setpoint: this.state.pitchSetpoint,
            actual_pitch_angle: this.state.actualPitchAngle,
            pitch_rate: this.state.pitchRate,
            rotor_speed: this.state.rotorSpeed,
            power_output: this.state.powerOutput,
            blade_load: this.state.bladeLoad,
            tip_speed_ratio: this.state.tipSpeedRatio,
            power_coeff: this.state.powerCoeff,
            auto_pitch_control: this.controls.autoPitchControl,
            power_error: this.controllerState.pitchErrorHistory.length > 0 
                ? this.controllerState.pitchErrorHistory[this.controllerState.pitchErrorHistory.length - 1] * this.config.ratedPower
                : 0,
            pitch_integral: this.controllerState.pitchIntegral,
            rotor_angle: this.state.rotorAngle,
            run_time: this.state.runTime
        };
    }

    getControlEvaluationData() {
        return {
            timestamp: new Date().toISOString(),
            controls: this.getControls(),
            states: this.getState(),
            controller: {
                pitchIntegral: this.controllerState.pitchIntegral,
                pitchError: this.controllerState.pitchErrorHistory.length > 0 
                    ? this.controllerState.pitchErrorHistory[this.controllerState.pitchErrorHistory.length - 1] 
                    : 0,
                pitchSetpoint: this.state.pitchSetpoint
            },
            performance: {
                powerCoeff: this.state.powerCoeff,
                tipSpeedRatio: this.state.tipSpeedRatio,
                powerOutput: this.state.powerOutput,
                efficiency: this.state.powerOutput > 0 && this.controls.windSpeed >= this.config.cutInWindSpeed
                    ? this.state.powerCoeff / 0.48 * 100
                    : 0
            }
        };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = WindTurbineDynamics;
}
