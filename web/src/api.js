export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message ?? 'The site cannot be reached. Check your connection and try again.');
    this.status = status;
    this.code = data?.error;
    this.field = data?.field;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0);
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data ?? (res.status === 429 || res.status >= 500 ? { message: 'The site is very busy. Wait a few seconds and try again.' } : undefined));
  return data;
}

export const post = (path, body) => api(path, { method: 'POST', body });

export const rupees = (n) => (n ? `₹${n.toLocaleString('en-IN')}` : 'Free');
export const teamSize = (e) => (e.teamMax === 1 ? 'Solo' : e.teamMin === e.teamMax ? `Team of ${e.teamMin}` : `Team of ${e.teamMin} to ${e.teamMax}`);
export const feeText = (s) => (s.fee ? `${rupees(s.fee)} per ${s.feeUnit === 'person' ? 'person' : 'team'}` : 'Free');
