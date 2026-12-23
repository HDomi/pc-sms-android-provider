package com.smsbridge.provider.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.smsbridge.provider.BridgeService
import com.smsbridge.provider.BuildConfig
import com.smsbridge.provider.R
import com.smsbridge.provider.stopBridge
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * 폰에 보이는 유일한 화면. 연결 상태 · 진행률을 보여 주고,
 * PC 가 adb 로 권한을 못 준 기기(샤오미 등)를 위해 권한 · 절전 예외를 직접 요청하는 버튼을 둔다.
 * 연결(토큰)은 PC 만 시작할 수 있으므로 여기서는 연결을 시작하지 않는다.
 */
class StatusActivity : Activity() {

    private val scope = MainScope()
    private var collectJob: Job? = null
    private lateinit var title: TextView
    private lateinit var detail: TextView
    private lateinit var permButton: Button
    private lateinit var batteryButton: Button
    private lateinit var stopButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
            setBackgroundColor(Color.WHITE)
        }
        root.addView(TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 24f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#1D2330"))
        })
        root.addView(TextView(this).apply {
            text = "PC에서 보내는 문자를 이 폰으로 전송합니다 · v${BuildConfig.VERSION_NAME}"
            setTextColor(Color.parseColor("#6B7385"))
            setPadding(0, pad / 4, 0, pad)
        })
        title = TextView(this).apply {
            textSize = 18f
            setTypeface(typeface, Typeface.BOLD)
        }
        detail = TextView(this).apply {
            textSize = 15f
            setTextColor(Color.parseColor("#3A4253"))
            setPadding(0, pad / 3, 0, pad)
        }
        root.addView(title)
        root.addView(detail)

        permButton = Button(this).apply {
            text = "문자 권한 허용"
            setOnClickListener { requestPermissions(neededPermissions().toTypedArray(), 1) }
        }
        batteryButton = Button(this).apply {
            text = "배터리 최적화 예외 (화면 꺼져도 계속 보내기)"
            setOnClickListener { requestBatteryExemption() }
        }
        stopButton = Button(this).apply {
            text = "연결 끊기"
            setOnClickListener { stopBridge(this@StatusActivity) }
        }
        for (b in listOf(permButton, batteryButton, stopButton)) {
            root.addView(b, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = pad / 3 })
        }
        root.addView(TextView(this).apply {
            text = "연결은 PC 앱이 USB(adb)로 시작합니다. 폰에서 할 일은 USB 디버깅 허용뿐입니다."
            setTextColor(Color.parseColor("#6B7385"))
            textSize = 13f
            gravity = Gravity.START
            setPadding(0, pad, 0, 0)
        })
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        collectJob = scope.launch {
            BridgeService.status.collect { s ->
                title.text = s.message
                title.setTextColor(Color.parseColor(if (s.connected) "#1F9D55" else "#C27C0E"))
                detail.text = s.job ?: if (s.running) "PC에서 보낼 문자를 기다리는 중" else "PC 앱을 켜고 USB로 연결하면 자동으로 시작됩니다"
                stopButton.isEnabled = s.running
            }
        }
        refreshButtons()
    }

    override fun onStop() {
        collectJob?.cancel()
        super.onStop()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        refreshButtons()
    }

    private fun neededPermissions(): List<String> {
        val all = mutableListOf(Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_SMS, Manifest.permission.READ_CONTACTS)
        if (Build.VERSION.SDK_INT >= 33) all += Manifest.permission.POST_NOTIFICATIONS
        return all.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    }

    private fun refreshButtons() {
        val missing = neededPermissions()
        permButton.isEnabled = missing.isNotEmpty()
        permButton.text = if (missing.isEmpty()) "문자 권한 허용됨" else "문자 권한 허용 (${missing.size}개 필요)"
        val pm = getSystemService(PowerManager::class.java)
        val exempt = pm.isIgnoringBatteryOptimizations(packageName)
        batteryButton.isEnabled = !exempt
        batteryButton.text = if (exempt) "배터리 최적화 예외됨" else "배터리 최적화 예외 (화면 꺼져도 계속 보내기)"
    }

    @SuppressLint("BatteryLife")
    private fun requestBatteryExemption() {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).setData(Uri.parse("package:$packageName"))
        runCatching { startActivity(intent) }.onFailure { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
    }
}
