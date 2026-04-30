# Forecasting Ledger System

一个轻量级预测平台后端服务，围绕账户余额、订单状态流转和账本一致性实现了预测交易的核心流程。

项目当前包含：

- 静态用户种子数据
- 充值与下注幂等
- 下注状态机
- 追加式账本
- 管理员对账
- 自动化测试

当前实现使用 **Python 标准库 + SQLite**，启动简单，适合本地直接运行和验证。

## 运行环境

- Python 3.14+
- SQLite（系统自带即可）

## 启动服务

```bash
python3 server.py
```

默认地址：

```text
http://127.0.0.1:3000
```

数据库文件默认写入：

```text
data/dev.db
```

可通过环境变量覆盖：

```bash
PORT=3001 DATABASE_PATH=data/local.db python3 server.py
```

## 运行测试

```bash
python3 -m unittest tests.test_api -v
```

测试会使用临时数据库文件，不会污染开发数据。

## 业务规则

- 金额统一按整数处理，避免浮点误差。
- `WIN` 采用 `2x stake` 派彩：
  - 下单时先扣除下注额
  - 结算获胜时返还本金并发放等额盈利
  - 例如下注 `40`，`WIN` 时入账 `80`

## API 概览

### 用户列表

`GET /api/users`

### 充值

`POST /api/users/:id/deposit`

Header:

```text
Idempotency-Key: <string>
```

Body:

```json
{
  "amount": 100
}
```

### 下注

`POST /api/bets`

Header:

```text
Idempotency-Key: <string>
```

Body:

```json
{
  "userId": 1,
  "gameId": "match-001",
  "amount": 50
}
```

### 结算

`POST /api/bets/:id/settle`

Body:

```json
{
  "result": "WIN"
}
```

### 取消

`POST /api/bets/:id/cancel`

### 对账

`GET /api/admin/reconcile?userId=1`

返回内容包括：

- 当前数据库余额
- 账本推导余额
- 订单状态统计
- 异常列表

## 设计说明

### 幂等性

- 充值和下注都强制要求 `Idempotency-Key`
- 相同 key + 相同请求体：返回第一次的结果
- 相同 key + 不同请求体：返回 `409 Conflict`

### 账本

账本采用 append-only 设计，支持：

- `DEPOSIT`
- `BET_DEBIT`
- `BET_CREDIT`
- `BET_REFUND`

`users.balance` 只在账本写入的同一事务中同步更新。

### 状态机

支持状态：

- `PLACED`
- `SETTLED`
- `CANCELLED`

允许流转：

- `PLACED -> SETTLED`
- `PLACED -> CANCELLED`

`SETTLED` 和 `CANCELLED` 为终态。

### 事务与一致性

以下操作全部在 SQLite 事务中执行：

- 充值
- 下单
- 结算
- 取消

这样保证：

- 余额更新和账本追加一致
- 状态流转和退款/派奖一致
- 幂等记录和业务结果一致

## 测试覆盖

当前测试覆盖以下关键场景：

1. 充值成功后余额增加
2. 充值幂等只生效一次
3. 余额不足时下注失败
4. 下注幂等只扣款一次
5. `WIN` 结算后余额正确增加
6. 已结算订单不可重复结算
7. 取消退款后对账正常
