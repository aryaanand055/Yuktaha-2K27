# Payment webhook, for the PSG payment portal's team

Please call this address from your server when a payment for Yuktaha succeeds:

`POST https://yuktaha.psgitech.ac.in/api/payments/webhook`

It is optional. Without it, the site still finds payments by asking `GetRegDetail` every 15 minutes, and sooner for someone who has just gone to pay.

## Body

JSON, for example:

```json
{ "id": "TXN20270105000123", "phone": "9876543210", "paymentId": 86, "receiptNo": "YK-1042", "amount": 450 }
```

| Field | Needed | Meaning |
| --- | --- | --- |
| `id` | Yes | Your transaction ID. Use the same one when you repeat a call |
| `phone` | Yes | The phone number that was registered and paid for |
| `paymentId` | Recommended | The `Participant_type` that was paid for |
| `receiptNo`, `amount` | No | Kept for the records |

## Signature

Send two headers:

- `X-Yuktaha-Timestamp`: the current time in Unix seconds
- `X-Yuktaha-Signature`: the hex HMAC-SHA256 of the timestamp, a full stop, and the exact body, using the secret we share with you privately

```js
const time = Math.floor(Date.now() / 1000).toString();
const signature = crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
```

```csharp
var time = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
var signature = Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes($"{time}.{body}"))).ToLower();
```

## Answers

| Status | Meaning |
| --- | --- |
| 202 or 200 | Received. A repeat of the same `id` is harmless |
| 400 | A field is missing or wrong |
| 401 | Wrong signature, or a timestamp more than 5 minutes off |
| 429 or 5xx | Please try again later, with a new timestamp and the same `id` |

The site never confirms a team from this call alone. It asks `GetRegDetail` first, so `Paid_status` must already be 1 when you call.
