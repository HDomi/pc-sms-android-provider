package com.smsbridge.provider.sim

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.telephony.SubscriptionManager
import com.smsbridge.provider.conn.Protocol

/** 듀얼심이면 SIM 목록을 PC 에 알려 주고, PC 가 고른 subId 로 보낸다 (SmsSender). */
object SimSelector {
    fun list(context: Context): List<Protocol.Sim> {
        if (context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
            return emptyList()
        }
        return try {
            val sm = context.getSystemService(SubscriptionManager::class.java) ?: return emptyList()
            sm.activeSubscriptionInfoList.orEmpty().map {
                Protocol.Sim(
                    subId = it.subscriptionId,
                    slot = it.simSlotIndex,
                    carrier = it.carrierName?.toString().orEmpty(),
                    displayName = it.displayName?.toString().orEmpty(),
                )
            }
        } catch (e: SecurityException) {
            emptyList()
        }
    }
}
