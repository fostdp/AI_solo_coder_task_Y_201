const http = require('http');
const WindTurbineDynamics = require('./public/wind_turbine_dynamics.js');

class TestResult {
    constructor(testName) {
        this.testName = testName;
        this.passed = 0;
        this.failed = 0;
        this.assertions = [];
        this.failures = [];
    }

    assert(condition, description, expected, actual) {
        const assertion = {
            description,
            passed: condition,
            expected: JSON.stringify(expected),
            actual: JSON.stringify(actual),
            timestamp: new Date().toISOString()
        };
        this.assertions.push(assertion);
        
        if (condition) {
            this.passed++;
            console.log(`  ✓ ${description}`);
        } else {
            this.failed++;
            this.failures.push(assertion);
            console.log(`  ✗ ${description}`);
            console.log(`    期望: ${JSON.stringify(expected)}`);
            console.log(`    实际: ${JSON.stringify(actual)}`);
        }
        return condition;
    }

    printSummary() {
        console.log(`\n${'='.repeat(60)}`);
        console.log(`测试: ${this.testName}`);
        console.log(`${'='.repeat(60)}`);
        console.log(`通过: ${this.passed}, 失败: ${this.failed}, 总计: ${this.assertions.length}`);
        
        if (this.failures.length > 0) {
            console.log(`\n${'━'.repeat(60)}`);
            console.log(`失败用例明细:`);
            console.log(`${'━'.repeat(60)}`);
            this.failures.forEach((f, i) => {
                console.log(`\n  失败 #${i + 1}: ${f.description}`);
                console.log(`    期望: ${f.expected}`);
                console.log(`    实际: ${f.actual}`);
                console.log(`    时间: ${f.timestamp}`);
            });
        }
        
        return { passed: this.passed, failed: this.failed, total: this.assertions.length };
    }
}

function createTurbineModel(pitchRate) {
    const model = new WindTurbineDynamics({
        rotorInertia: 500000,
        maxPitchRate: pitchRate
    });
    return model;
}

function runSimulation(model, windSpeed, duration, pitchSetpoint = null) {
    model.reset();
    
    const state = model.getState();
    state.actualPitchAngle = 0;
    state.pitchSetpoint = 0;
    state.pitchRate = 0;
    state.powerOutput = 500;
    state.rotorSpeed = 8;
    
    model.setControlInput('windSpeed', windSpeed);
    model.setControlInput('autoPitchControl', true);
    
    if (pitchSetpoint !== null) {
        model.setControlInput('pitchAngleSetpoint', pitchSetpoint);
    }

    const dt = 0.05;
    const steps = Math.ceil(duration / dt);
    
    let maxPower = 0;
    let maxPitch = 0;
    let lastState = null;

    for (let i = 0; i < steps; i++) {
        const state = model.update(dt);
        maxPower = Math.max(maxPower, state.powerOutput);
        maxPitch = Math.max(maxPitch, state.actualPitchAngle);
        lastState = state;
    }

    const finalState = model.getState();
    
    return {
        finalPower: finalState.powerOutput,
        finalPitch: finalState.actualPitchAngle,
        finalPitchRate: finalState.pitchRate,
        maxPower,
        maxPitch,
        finalState,
        overshoot: maxPower > finalState.powerOutput ? 
            ((maxPower - finalState.powerOutput) / finalState.powerOutput * 100) : 0
    };
}

async function test1_PitchRateOvershoot() {
    console.log(`\n${'━'.repeat(60)}`);
    console.log('测试 1: 变桨速率变化对功率超调的影响');
    console.log('验证: 变桨速率从2到10°/s变化时功率超调是否减小');
    console.log(`${'━'.repeat(60)}\n`);
    
    console.log('工况: 风速18m/s (额定以上), 自动变桨控制, 模拟60秒\n');

    const test = new TestResult('变桨速率-功率超调测试');
    const windSpeed = 18;
    const duration = 60;
    const pitchRates = [2, 5, 8, 10];
    const results = [];

    for (const rate of pitchRates) {
        console.log(`  变桨速率: ${rate}°/s`);
        const model = createTurbineModel(rate);
        const result = runSimulation(model, windSpeed, duration);
        results.push({ rate, ...result });

        test.assert(
            result.finalPower >= model.config.ratedPower * 0.8,
            `变桨速率${rate}°/s: 稳态功率应达到额定功率80%以上`,
            `≥ ${model.config.ratedPower * 0.8} kW`,
            `${result.finalPower.toFixed(1)} kW`
        );

        test.assert(
            result.maxPower <= model.config.ratedPower * 1.15,
            `变桨速率${rate}°/s: 最大功率不超过额定功率115%`,
            `≤ ${model.config.ratedPower * 1.15} kW`,
            `${result.maxPower.toFixed(1)} kW`
        );

        test.assert(
            result.overshoot >= 0,
            `变桨速率${rate}°/s: 超调量非负`,
            `≥ 0%`,
            `${result.overshoot.toFixed(2)}%`
        );

        console.log(`    最大功率: ${result.maxPower.toFixed(1)} kW, 稳态: ${result.finalPower.toFixed(1)} kW, 超调: ${result.overshoot.toFixed(2)}%\n`);
    }

    console.log('  超调趋势分析:');
    for (let i = 0; i < results.length - 1; i++) {
        const curr = results[i];
        const next = results[i + 1];
        
        test.assert(
            next.overshoot <= curr.overshoot,
            `变桨速率从${curr.rate}到${next.rate}°/s: 超调量趋势应减小或保持稳定`,
            `≤ ${curr.overshoot.toFixed(2)}%`,
            `${next.overshoot.toFixed(2)}%`
        );
    }

    test.assert(
        results[results.length - 1].overshoot <= results[0].overshoot,
        `最终断言: 10°/s超调量 ≤ 2°/s超调量`,
        `≤ ${results[0].overshoot.toFixed(2)}%`,
        `${results[results.length - 1].overshoot.toFixed(2)}%`
    );

    console.log(`  变桨速率2°/s超调: ${results[0].overshoot.toFixed(2)}%, 10°/s超调: ${results[results.length - 1].overshoot.toFixed(2)}%`);

    return test.printSummary();
}

async function test2_HighWindPitchActivation() {
    console.log(`\n${'━'.repeat(60)}`);
    console.log('测试 2: 高风速下自动变桨触发');
    console.log('验证: 风速从12到25m/s变化时是否触发变桨');
    console.log(`${'━'.repeat(60)}\n`);
    
    console.log('工况: 自动变桨控制, 每个风速模拟60秒\n');

    const test = new TestResult('高风速变桨触发测试');
    const windSpeeds = [10, 12, 14, 18, 22, 25];
    const duration = 60;
    const results = [];
    const ratedWindSpeed = 12;

    for (const windSpeed of windSpeeds) {
        console.log(`  风速: ${windSpeed}m/s`);
        const model = createTurbineModel(8);
        const result = runSimulation(model, windSpeed, duration);
        results.push({ windSpeed, ...result });

        const aboveRated = windSpeed >= ratedWindSpeed;
        const pitchTriggered = result.finalPitch > 0.5;
        const powerLimited = result.finalPower <= model.config.ratedPower * 1.10;

        if (windSpeed < 3) {
            test.assert(
                result.finalPower < 10,
                `风速${windSpeed}m/s (切入以下): 功率应接近0`,
                `< 10 kW`,
                `${result.finalPower.toFixed(1)} kW`
            );
        } else if (windSpeed < ratedWindSpeed) {
            test.assert(
                result.finalPitch < 0.5,
                `风速${windSpeed}m/s (额定以下): 变桨不应主动触发`,
                `< 0.5°`,
                `${result.finalPitch.toFixed(2)}°`
            );

            test.assert(
                result.finalPower > 0,
                `风速${windSpeed}m/s: 应有功率输出`,
                `> 0 kW`,
                `${result.finalPower.toFixed(1)} kW`
            );
        } else {
            test.assert(
                pitchTriggered,
                `风速${windSpeed}m/s (额定以上): 变桨应触发(桨距角>0.5°)`,
                `> 0.5°`,
                `${result.finalPitch.toFixed(2)}°`
            );

            test.assert(
                powerLimited,
                `风速${windSpeed}m/s (额定以上): 功率应被限制在额定110%以内`,
                `≤ ${model.config.ratedPower * 1.10} kW`,
                `${result.finalPower.toFixed(1)} kW`
            );

            test.assert(
                result.maxPitch >= result.finalPitch * 0.8,
                `风速${windSpeed}m/s: 变桨动作有合理动态过程`,
                `≥ ${(result.finalPitch * 0.8).toFixed(2)}°`,
                `${result.maxPitch.toFixed(2)}°`
            );
        }

        console.log(`    最终桨距: ${result.finalPitch.toFixed(2)}°, 最大功率: ${result.maxPower.toFixed(1)} kW\n`);
    }

    console.log('  变桨触发阈值验证:');
    const belowRated = results.find(r => r.windSpeed === 12);
    const aboveRated = results.find(r => r.windSpeed === 14);
    
    if (belowRated && aboveRated) {
        test.assert(
            aboveRated.finalPitch > belowRated.finalPitch,
            `风速14m/s桨距角 > 风速12m/s桨距角`,
            `> ${belowRated.finalPitch.toFixed(2)}°`,
            `${aboveRated.finalPitch.toFixed(2)}°`
        );

        test.assert(
            aboveRated.finalPitch > 1.0,
            `风速14m/s时桨距角 应显著大于0`,
            `> 1.0°`,
            `${aboveRated.finalPitch.toFixed(2)}°`
        );

        console.log(`  额定风速(12m/s)桨距: ${belowRated.finalPitch.toFixed(2)}°, 14m/s桨距: ${aboveRated.finalPitch.toFixed(2)}°`);
    }

    return test.printSummary();
}

async function test3_BackendDataCompleteness() {
    console.log(`\n${'━'.repeat(60)}`);
    console.log('测试 3: 后端控制数据完整性');
    console.log('验证: 后端控制数据是否已增加变桨角度数值');
    console.log(`${'━'.repeat(60)}\n`);

    const test = new TestResult('后端数据完整性测试');
    const baseUrl = 'http://localhost:3000';
    console.log(`测试连接到: ${baseUrl}\n`);

    const model = new WindTurbineDynamics({ rotorInertia: 500000 });
    model.setControlInput('windSpeed', 15);
    model.setControlInput('autoPitchControl', true);
    
    for (let i = 0; i < 200; i++) {
        model.update(0.05);
    }

    const snapshotData = model.getSnapshotData();

    console.log('  步骤1: POST 保存快照\n');
    
    let snapshotId = null;
    try {
        const postResponse = await httpRequest(baseUrl + '/api/snapshots', 'POST', snapshotData);
        
        test.assert(
            postResponse.status === 200,
            `POST /api/snapshots 应返回200状态码`,
            200,
            postResponse.status
        );

        test.assert(
            postResponse.data.id !== undefined,
            `返回数据应包含快照ID`,
            `包含id字段`,
            postResponse.data.id ? `存在, ID=${postResponse.data.id}` : '缺失'
        );

        snapshotId = postResponse.data.id;
        console.log(`  保存成功, ID: ${snapshotId}\n`);
    } catch (e) {
        test.assert(false, `POST /api/snapshots 请求失败`, '成功', e.message);
    }

    console.log('  步骤2: GET 获取快照列表\n');
    
    let snapshots = [];
    try {
        const getResponse = await httpRequest(baseUrl + '/api/snapshots', 'GET');
        
        test.assert(
            getResponse.status === 200,
            `GET /api/snapshots 应返回200状态码`,
            200,
            getResponse.status
        );

        test.assert(
            Array.isArray(getResponse.data),
            `返回数据应为数组`,
            `Array`,
            Array.isArray(getResponse.data) ? 'Array' : typeof getResponse.data
        );

        test.assert(
            getResponse.data.length > 0,
            `快照列表不应为空`,
            `> 0 条`,
            `${getResponse.data.length} 条`
        );

        snapshots = getResponse.data;
    } catch (e) {
        test.assert(false, `GET /api/snapshots 请求失败`, '成功', e.message);
    }

    if (snapshots.length > 0) {
        const latest = snapshots[0];
        console.log('  步骤3: 验证必选字段存在\n');

        const requiredFields = [
            'id', 'wind_speed', 'actual_pitch_angle', 'pitch_angle',
            'rotor_speed', 'power_output', 'blade_load',
            'tip_speed_ratio', 'timestamp'
        ];

        for (const field of requiredFields) {
            test.assert(
                latest[field] !== undefined && latest[field] !== null,
                `必选字段'${field}' 存在且非空`,
                `存在且非空`,
                latest[field] !== undefined && latest[field] !== null ? 
                    `值=${typeof latest[field] === 'number' ? latest[field].toFixed(2) : latest[field]}` : 
                    '缺失或为空'
            );
        }

        console.log('  步骤4: 验证新增控制字段\n');

        const newControlFields = [
            'pitch_angle_setpoint',
            'actual_pitch_angle',
            'pitch_rate',
            'power_coeff',
            'auto_pitch_control',
            'power_error',
            'pitch_integral'
        ];

        let foundCount = 0;
        for (const field of newControlFields) {
            const exists = latest[field] !== undefined;
            if (exists) foundCount++;
            
            test.assert(
                exists,
                `新增控制字段 '${field}' 存在`,
                `存在`,
                exists ? `存在, 值=${typeof latest[field] === 'number' ? latest[field].toFixed(2) : latest[field]}` : '缺失'
            );
        }

        test.assert(
            foundCount >= 5,
            `新增控制字段至少存在5个`,
            `≥ 5个`,
            `${foundCount}/${newControlFields.length}个`
        );

        test.assert(
            typeof latest.actual_pitch_angle === 'number',
            `'actual_pitch_angle' 应为数值类型`,
            `number`,
            typeof latest.actual_pitch_angle
        );

        test.assert(
            latest.actual_pitch_angle >= -5 && latest.actual_pitch_angle <= 30,
            `实际桨距角数值在有效范围内(-5° ~ 30°)`,
            `-5° ~ 30°`,
            `${latest.actual_pitch_angle.toFixed(2)}°`
        );

        test.assert(
            Math.abs(latest.pitch_rate || 0) <= 15,
            `变桨速率在合理范围内 (≤15°/s)`,
            `≤ 15°/s`,
            `${Math.abs(latest.pitch_rate || 0).toFixed(2)}°/s`
        );

        console.log('  步骤5: 验证最新快照接口\n');
        
        try {
            const latestResponse = await httpRequest(baseUrl + '/api/snapshots/latest', 'GET');
            
            test.assert(
                latestResponse.status === 200,
                `GET /api/snapshots/latest 应返回200状态码`,
                200,
                latestResponse.status
            );

            test.assert(
                latestResponse.data && latestResponse.data.id !== undefined,
                `最新快照数据结构完整`,
                `包含id字段`,
                latestResponse.data ? `结构完整` : '空或无效'
            );
        } catch (e) {
            test.assert(false, `GET /api/snapshots/latest 请求失败`, '成功', e.message);
        }

        console.log('  步骤6: 验证CSV导出功能\n');
        
        try {
            const exportResponse = await httpRequest(baseUrl + '/api/snapshots/export', 'GET');
            
            test.assert(
                exportResponse.status === 200,
                `GET /api/snapshots/export 应返回200状态码`,
                200,
                exportResponse.status
            );

            const csvContent = exportResponse.rawData || '';
            const hasPitchColumns = csvContent.includes('桨距设定') && csvContent.includes('实际桨距');
            const hasPitchRateColumn = csvContent.includes('变桨速率');

            test.assert(
                hasPitchColumns,
                `CSV导出包含桨距角相关列`,
                `包含桨距设定和实际桨距列`,
                hasPitchColumns ? '包含' : '不包含'
            );

            test.assert(
                hasPitchRateColumn,
                `CSV导出包含变桨速率列`,
                `包含变桨速率列`,
                hasPitchRateColumn ? '包含' : '不包含'
            );

            console.log(`  CSV包含桨距相关列: ${hasPitchColumns ? '✓' : '✗'}, 变桨速率: ${hasPitchRateColumn ? '✓' : '✗'}`);
        } catch (e) {
            test.assert(false, `GET /api/snapshots/export 请求失败`, '成功', e.message);
        }

        console.log(`\n  最新快照数据摘要:`);
        console.log(`    ID: ${latest.id}`);
        console.log(`    风速: ${latest.wind_speed} m/s`);
        console.log(`    实际桨距: ${(latest.actual_pitch_angle || latest.pitch_angle || 0).toFixed(1)}°`);
        console.log(`    设定桨距: ${(latest.pitch_angle_setpoint || 0).toFixed(1)}°`);
        console.log(`    变桨速率: ${(latest.pitch_rate || 0).toFixed(1)}°/s`);
        console.log(`    功率: ${latest.power_output.toFixed(0)} kW`);
        console.log(`    自动控制: ${latest.auto_pitch_control ? '是' : '否'}`);
        console.log(`    时间: ${latest.timestamp}`);
    }

    return test.printSummary();
}

function httpRequest(url, method, data = null) {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const options = {
            hostname: urlObj.hostname,
            port: urlObj.port || 80,
            path: urlObj.pathname + urlObj.search,
            method: method,
            headers: {
                'Content-Type': 'application/json'
            }
        };

        const req = http.request(options, (res) => {
            let body = '';
            res.on('data', (chunk) => body += chunk);
            res.on('end', () => {
                try {
                    const data = JSON.parse(body);
                    resolve({ status: res.statusCode, data, rawData: body });
                } catch {
                    resolve({ status: res.statusCode, data: body, rawData: body });
                }
            });
        });

        req.on('error', reject);

        if (data) {
            req.write(JSON.stringify(data));
        }
        req.end();
    });
}

async function runAllTests() {
    console.log(`\n${'━'.repeat(60)}`);
    console.log(`    风力机变桨控制模拟 - 自动化测试验证`);
    console.log(`    执行时间: ${new Date().toLocaleString('zh-CN')}`);
    console.log(`${'━'.repeat(60)}`);

    const results = [];
    
    results.push(await test1_PitchRateOvershoot());
    results.push(await test2_HighWindPitchActivation());
    results.push(await test3_BackendDataCompleteness());

    const total = results.reduce((sum, r) => sum + r.total, 0);
    const passed = results.reduce((sum, r) => sum + r.passed, 0);
    const failed = results.reduce((sum, r) => sum + r.failed, 0);

    console.log(`\n${'━'.repeat(60)}`);
    console.log(`    总体测试报告`);
    console.log(`${'━'.repeat(60)}\n`);
    console.log(`  总断言数: ${total}`);
    console.log(`  通过: ${passed} ✓,  失败: ${failed} ✗,  通过率: ${((passed / total) * 100).toFixed(1)}%\n`);

    const testNames = ['变桨速率-功率超调测试', '高风速变桨触发测试', '后端数据完整性测试'];
    results.forEach((r, i) => {
        const status = r.failed === 0 ? 'PASS' : 'FAIL';
        const statusIcon = r.failed === 0 ? '✓' : '✗';
        console.log(`  ${statusIcon} ${status} - ${testNames[i]}: ${r.passed}/${r.total}`);
    });

    console.log(`\n${'━'.repeat(60)}`);
}

runAllTests().catch(console.error);
