//! Tonki fee: cobra una comisión sobre un pago en un token Stellar (XLM o USDC vía SAC).
//!
//! `pay(payer, merchant, amount)`: el pagador firma una sola vez; el contrato manda
//! `amount - fee` al negocio y `fee` a la tesorería de Tonki. La comisión es
//! `floor(amount * fee_bps / 10_000)`, nunca mayor que `MAX_FEE_BPS` (10 %).
//!
//! Solo `admin` cambia la tasa o la tesorería. Los montos van en la unidad mínima del
//! token (stroops para XLM, 7 decimales).
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
};

/// Tope de la comisión: 1000 bps = 10 %.
pub const MAX_FEE_BPS: u32 = 1_000;
const BPS_DENOMINATOR: i128 = 10_000;

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = 15 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidFee = 1,
    InvalidAmount = 2,
    NotInitialized = 3,
    SameParty = 4,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Treasury,
    Token,
    FeeBps,
}

#[contractevent]
pub struct FeeCollected {
    #[topic]
    pub payer: Address,
    #[topic]
    pub merchant: Address,
    pub amount: i128,
    pub fee: i128,
}

#[contractevent]
pub struct FeeBpsChanged {
    pub old_bps: u32,
    pub new_bps: u32,
}

#[contract]
pub struct TonkiFee;

fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key) -> Result<T, Error> {
    env.storage().instance().get(key).ok_or(Error::NotInitialized)
}

#[contractimpl]
impl TonkiFee {
    pub fn __constructor(
        env: Env,
        admin: Address,
        treasury: Address,
        token: Address,
        fee_bps: u32,
    ) -> Result<(), Error> {
        if fee_bps > MAX_FEE_BPS {
            return Err(Error::InvalidFee);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Treasury, &treasury);
        s.set(&Key::Token, &token);
        s.set(&Key::FeeBps, &fee_bps);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Comisión que se cobraría por `amount`, sin mover fondos (redondeo hacia abajo).
    pub fn fee_for(env: Env, amount: i128) -> Result<i128, Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let bps: u32 = get(&env, &Key::FeeBps)?;
        Ok(amount * (bps as i128) / BPS_DENOMINATOR)
    }

    /// Cobra `amount` al pagador: `amount - fee` al negocio, `fee` a la tesorería.
    /// Devuelve la comisión cobrada. Requiere la firma de `payer`.
    pub fn pay(env: Env, payer: Address, merchant: Address, amount: i128) -> Result<i128, Error> {
        payer.require_auth();
        let fee = Self::fee_for(env.clone(), amount)?;
        let treasury: Address = get(&env, &Key::Treasury)?;
        let token_addr: Address = get(&env, &Key::Token)?;
        if payer == merchant {
            return Err(Error::SameParty);
        }
        let token = token::Client::new(&env, &token_addr);
        token.transfer(&payer, &merchant, &(amount - fee));
        if fee > 0 {
            token.transfer(&payer, &treasury, &fee);
        }
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        FeeCollected { payer, merchant, amount, fee }.publish(&env);
        Ok(fee)
    }

    pub fn set_fee_bps(env: Env, new_bps: u32) -> Result<(), Error> {
        let admin: Address = get(&env, &Key::Admin)?;
        admin.require_auth();
        if new_bps > MAX_FEE_BPS {
            return Err(Error::InvalidFee);
        }
        let old_bps: u32 = get(&env, &Key::FeeBps)?;
        env.storage().instance().set(&Key::FeeBps, &new_bps);
        FeeBpsChanged { old_bps, new_bps }.publish(&env);
        Ok(())
    }

    pub fn set_treasury(env: Env, treasury: Address) -> Result<(), Error> {
        let admin: Address = get(&env, &Key::Admin)?;
        admin.require_auth();
        env.storage().instance().set(&Key::Treasury, &treasury);
        Ok(())
    }

    pub fn fee_bps(env: Env) -> Result<u32, Error> {
        get(&env, &Key::FeeBps)
    }
    pub fn treasury(env: Env) -> Result<Address, Error> {
        get(&env, &Key::Treasury)
    }
    pub fn token(env: Env) -> Result<Address, Error> {
        get(&env, &Key::Token)
    }
    pub fn admin(env: Env) -> Result<Address, Error> {
        get(&env, &Key::Admin)
    }
}

#[cfg(test)]
mod test;
