import { useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import "./app.scss";
import {
  provider, wallets, utilityWallet,
  escrow, escrowAsUtility, oracle, oracleAsUtility,
  toEth, toWei
} from "./eth";
import { ESCROW_ADDRESS, ORACLE_ADDRESS } from "./config";

const nowSec = () => Math.floor(Date.now()/1000);
const isPlaceholder = (addr) => !addr || addr.startsWith("0xYour");

export default function App() {
  const [users, setUsers] = useState([]);
  const [txs, setTxs] = useState([]);
  const [sendingBills, setSendingBills] = useState(false);
  const [status, setStatus] = useState("");

  // first 10 wallets are our “citizens”
  const userWallets = useMemo(() => wallets.slice(0, 10), []);

  async function refreshUsers() {
    const next = [];
    for (let idx = 0; idx < userWallets.length; idx++) {
      const w = userWallets[idx];

      // Always fetch balance so users show up even if contracts fail
      const balWei = await provider.getBalance(w.address);

      // Try reading bill/locked/paid; if contracts not set, fall back to zeros
      let bill = 0n, due = 0, lockedWei = 0n, paidWei = 0n;
      try {
        const br = await oracle.billOf(w.address);
        bill = br[0];
        due  = Number(br[1]);
      } catch (e) {
        // oracle not reachable — fine for first load
      }
      try {
        lockedWei = await escrow.locked(w.address);
        paidWei   = await escrow.paid(w.address);
      } catch (e) {
        // escrow not reachable — fine for first load
      }

      next.push({
        idx,
        address: w.address,
        balanceEth: toEth(balWei),
        billEth: toEth(bill),
        dueAt: due,
        lockedEth: toEth(lockedWei),
        paidEth: toEth(paidWei),
      });
    }
    setUsers(next);
  }

  async function loadPastEvents() {
    try {
      const iface = new ethers.Interface([
        "event PaymentInitiated(address indexed user, uint256 amount)",
        "event PaymentVerified(address indexed user, uint256 amount, bool success)",
        "event Settled(address indexed user, uint256 released)",
      ]);
      const logs = await provider.getLogs({
        address: escrow.target, fromBlock: 0n, toBlock: "latest"
      });
      const parsed = logs.map((l) => {
        try {
          const p = iface.parseLog({ topics: l.topics, data: l.data });
          if (!p) return null;
          if (p.name === "PaymentInitiated")
            return { blockNumber: Number(l.blockNumber), event: "PaymentInitiated", user: p.args.user, amountEth: toEth(p.args.amount) };
          if (p.name === "PaymentVerified")
            return { blockNumber: Number(l.blockNumber), event: "PaymentVerified", user: p.args.user, amountEth: toEth(p.args.amount), success: p.args.success };
          if (p.name === "Settled")
            return { blockNumber: Number(l.blockNumber), event: "Settled", user: p.args.user, amountEth: toEth(p.args.released) };
          return null;
        } catch { return null; }
      }).filter(Boolean);
      parsed.sort((a,b)=>a.blockNumber-b.blockNumber);
      setTxs(parsed);
    } catch (e) {
      // If escrow address is placeholder, getLogs will fail — ignore gracefully
    }
  }

  useEffect(() => {
    refreshUsers();
    loadPastEvents();

    // live listeners (only if addresses look valid)
    if (!isPlaceholder(String(escrow.target))) {
      escrow.on("PaymentInitiated", async () => { await loadPastEvents(); await refreshUsers(); });
      escrow.on("PaymentVerified", async () => { await loadPastEvents(); await refreshUsers(); });
      escrow.on("Settled",         async () => { await loadPastEvents(); await refreshUsers(); });
      return () => {
        escrow.removeAllListeners("PaymentInitiated");
        escrow.removeAllListeners("PaymentVerified");
        escrow.removeAllListeners("Settled");
      };
    }
  }, []);

  // Utility “Send Bills” for all users (2-day deadline)
  async function sendBills() {
    setSendingBills(true);
    try {
      const twoDays = 3600 / 3;
      for (let i = 0; i < userWallets.length; i++) {
        const w = userWallets[i];
        const amt = i < userWallets.length - 1 ? (0.25 + i * 0.05) : 12000;
        const tx = await oracleAsUtility.setBill(w.address, toWei(amt), nowSec() + twoDays);
        await tx.wait(); // IMPORTANT
      }
      await refreshUsers();
    } finally {
      setSendingBills(false);
    }
  }

  async function settleAll() {
    for (let u of users) {
      // only attempt if oracle shows a bill AND locked >= bill
      if (u.billEth > 0 && u.lockedEth >= u.billEth) {
        try {
          const tx = await escrowAsUtility.settle(u.address);
          await tx.wait();
        } catch (e) { console.warn("settle fail for", u.address, e); }
      }
    }
    await refreshUsers();
  }

  // Citizen “PAY”
  async function pay(idx) {
    if (isPlaceholder(ESCROW_ADDRESS)) {
      alert("Escrow address is not set. Paste your deployed address in src/config.js");
      return;
    }
    const row = users[idx];
    if (row.billEth <= 0) return;
    if (row.balanceEth < row.billEth) { alert("INSUFFICIENT"); return; }

    try {
      const userSigner = wallets[idx].connect(provider);
      const escrowAsUser = escrow.connect(userSigner);

      const tx = await escrowAsUser.pay({ value: toWei(row.billEth) });
      await tx.wait();

      // settle immediately for the demo
      const tx2 = await escrowAsUtility.settle(userSigner.address);
      await tx2.wait();

      await refreshUsers();
      await loadPastEvents();
    } catch (e) {
      console.error(e);
      alert("Payment failed. See console for details.");
    }
  }

  return (
    <div className="wrap">
      { (isPlaceholder(ESCROW_ADDRESS) || isPlaceholder(ORACLE_ADDRESS)) && (
        <div style={{background:"#ffe6e6",border:"1px solid #f5b5b5",padding:"10px",borderRadius:8,marginBottom:10}}>
          <b>Contracts not set:</b> Replace <code>ESCROW_ADDRESS</code> and <code>ORACLE_ADDRESS</code> in <code>src/config.js</code> with your deployed addresses.
        </div>
      )}

      <header>
        <h1>Utility Payments (Local, JS)</h1>
        <div className="utility">Utility signer: <code>{utilityWallet.address}</code></div>
        <div className="contracts">
          <div>Escrow: <code>{String(escrow.target)}</code></div>
          <div>Oracle: <code>{String(oracle.target)}</code></div>
        </div>
        <button className="send" disabled={sendingBills} onClick={sendBills}>
          {sendingBills ? "Sending bills..." : "Send Bills (20-minute deadline)"}
        </button>
        <button className="send" onClick={settleAll}>Settle All</button>
        {status && <div style={{marginTop:6,fontSize:12,color:"#444"}}>{status}</div>}
      </header>

      <section className="grid">
        {users.map((u) => {
          const dueStr = u.dueAt ? new Date(u.dueAt * 1000).toLocaleString() : "-";
          const insufficient = u.billEth > 0 && u.balanceEth < u.billEth;
          return (
            <div key={u.idx} className="card">
              <div className="addr">{u.address}</div>
              <div className="row"><span>Balance:</span> <b>{u.balanceEth.toFixed(4)} ETH</b></div>
              <div className="row"><span>Bill:</span> <b>{u.billEth.toFixed(4)} ETH</b></div>
              <div className="row"><span>Due:</span> <b>{dueStr}</b></div>
              <div className="row"><span>Locked:</span> <b>{u.lockedEth.toFixed(4)} ETH</b></div>
              <div className="row"><span>Paid (total):</span> <b>{u.paidEth.toFixed(4)} ETH</b></div>
              <button
                className={`pay ${insufficient ? "ins" : ""}`}
                onClick={() => pay(u.idx)}
                disabled={u.billEth <= 0}
                title={insufficient ? "INSUFFICIENT" : "PAY"}
              >
                {insufficient ? "INSUFFICIENT" : "PAY"}
              </button>
            </div>
          );
        })}
      </section>

      <section>
        <h2>Transactions</h2>
        <div className="txs">
          {txs.length === 0 && <div className="muted">No events yet.</div>}
          {txs.map((t, i) => (
            <div key={i} className="tx">
              <div className="badge">{t.event}</div>
              <div><span>Block</span> #{t.blockNumber}</div>
              <div className="mono">{t.user}</div>
              <div><span>Amount</span> {t.amountEth.toFixed(6)} ETH</div>
              {t.event === "PaymentVerified" && <div><span>Success</span> {String(t.success)}</div>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
