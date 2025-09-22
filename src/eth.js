import { ethers } from "ethers";
import { DEV_KEYS, RPC_URL, ESCROW_ABI, ORACLE_ABI, ESCROW_ADDRESS, ORACLE_ADDRESS, UTILITY_INDEX } from "./config";

export const provider = new ethers.JsonRpcProvider(RPC_URL);

// base wallets
export const wallets = DEV_KEYS.map(pk => new ethers.Wallet(pk, provider));

// SINGLE NonceManager instance for utility
const baseUtility = wallets[UTILITY_INDEX];
export const utilityWallet = new ethers.NonceManager(baseUtility);

// contracts
export const escrow = new ethers.Contract(ESCROW_ADDRESS, ESCROW_ABI, provider);
export const oracle = new ethers.Contract(ORACLE_ADDRESS, ORACLE_ABI, provider);

// bind with the managed signer
export const escrowAsUtility = escrow.connect(utilityWallet);
export const oracleAsUtility = oracle.connect(utilityWallet);

export const toEth = (wei) => Number(ethers.formatEther(wei));
export const toWei = (eth) => ethers.parseEther(String(eth));
