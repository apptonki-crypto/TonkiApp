#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    IntoVal,
};

struct Fx<'a> {
    env: Env,
    client: TonkiFeeClient<'a>,
    token: TokenClient<'a>,
    admin: Address,
    treasury: Address,
    payer: Address,
    merchant: Address,
}

fn setup<'a>(bps: u32) -> Fx<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let payer = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&payer, &1_000_0000000);
    let id = env.register(TonkiFee, (&admin, &treasury, &sac.address(), bps));
    Fx {
        client: TonkiFeeClient::new(&env, &id),
        token: TokenClient::new(&env, &sac.address()),
        env,
        admin,
        treasury,
        payer,
        merchant,
    }
}

#[test]
fn calcula_comision_en_bps() {
    let f = setup(250); // 2.5 %
    assert_eq!(f.client.fee_for(&100_0000000), 2_5000000);
    assert_eq!(f.client.fee_for(&1), 0); // redondeo hacia abajo
    assert_eq!(f.client.fee_for(&399), 9);
}

#[test]
fn pay_reparte_negocio_y_tesoreria() {
    let f = setup(250);
    let fee = f.client.pay(&f.payer, &f.merchant, &100_0000000);
    assert_eq!(fee, 2_5000000);
    assert_eq!(f.token.balance(&f.merchant), 97_5000000);
    assert_eq!(f.token.balance(&f.treasury), 2_5000000);
    assert_eq!(f.token.balance(&f.payer), 900_0000000);
}

#[test]
fn tasa_cero_no_manda_nada_a_tesoreria() {
    let f = setup(0);
    assert_eq!(f.client.pay(&f.payer, &f.merchant, &10_0000000), 0);
    assert_eq!(f.token.balance(&f.merchant), 10_0000000);
    assert_eq!(f.token.balance(&f.treasury), 0);
}

#[test]
fn rechaza_montos_invalidos() {
    let f = setup(250);
    assert_eq!(f.client.try_pay(&f.payer, &f.merchant, &0).unwrap_err().unwrap(), Error::InvalidAmount);
    assert_eq!(f.client.try_pay(&f.payer, &f.merchant, &-5).unwrap_err().unwrap(), Error::InvalidAmount);
    assert_eq!(f.client.try_pay(&f.payer, &f.payer, &10).unwrap_err().unwrap(), Error::SameParty);
}

#[test]
fn fondos_insuficientes_no_mueve_nada() {
    let f = setup(250);
    assert!(f.client.try_pay(&f.payer, &f.merchant, &2_000_0000000).is_err());
    assert_eq!(f.token.balance(&f.merchant), 0);
    assert_eq!(f.token.balance(&f.treasury), 0);
}

#[test]
fn admin_cambia_tasa_con_tope() {
    let f = setup(250);
    f.client.set_fee_bps(&500);
    assert_eq!(f.client.fee_bps(), 500);
    assert_eq!(f.client.try_set_fee_bps(&(MAX_FEE_BPS + 1)).unwrap_err().unwrap(), Error::InvalidFee);
}

#[test]
#[should_panic]
fn constructor_rechaza_tasa_sobre_el_tope() {
    let env = Env::default();
    let a = Address::generate(&env);
    env.register(TonkiFee, (&a, &a, &a, MAX_FEE_BPS + 1));
}

#[test]
fn no_autorizado_no_puede_cambiar_tasa() {
    let f = setup(250);
    let intruso = Address::generate(&f.env);
    // Solo el intruso firma, no el admin.
    f.env.mock_auths(&[MockAuth {
        address: &intruso,
        invoke: &MockAuthInvoke {
            contract: &f.client.address,
            fn_name: "set_fee_bps",
            args: (900u32,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.client.try_set_fee_bps(&900).is_err());
    assert_eq!(f.client.fee_bps(), 250);
}

#[test]
fn nadie_paga_por_otro_sin_su_firma() {
    let f = setup(250);
    let intruso = Address::generate(&f.env);
    f.env.mock_auths(&[MockAuth {
        address: &intruso,
        invoke: &MockAuthInvoke {
            contract: &f.client.address,
            fn_name: "pay",
            args: (f.payer.clone(), f.merchant.clone(), 10_0000000i128).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.client.try_pay(&f.payer, &f.merchant, &10_0000000).is_err());
    assert_eq!(f.token.balance(&f.payer), 1_000_0000000);
}

#[test]
fn admin_cambia_tesoreria() {
    let f = setup(250);
    let nueva = Address::generate(&f.env);
    f.client.set_treasury(&nueva);
    f.client.pay(&f.payer, &f.merchant, &100_0000000);
    assert_eq!(f.token.balance(&nueva), 2_5000000);
    assert_eq!(f.token.balance(&f.treasury), 0);
    let _ = &f.admin;
}
