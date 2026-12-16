import { apiPrefix, httpCode } from '@/config'
import { Message } from '@arco-design/web-vue'
import { useCredentialStore } from '@/stores/credential.ts'
import router from '@/router'

// 超时时间为100秒
const TIME_OUT = 100000

// fetch默认参数
const baseFetchOptions = {
  method: 'GET',
  mode: 'cors',
  credentials: 'include',
  headers: new Headers({
    'Content-Type': 'application/json',
  }),
  redirect: 'follow',
}

// fetch参数类型
type FetchOptionType = Omit<RequestInit, 'body'> & {
  params?: Record<string, any>
  body?: BodyInit | Record<string, any> | null
}

// 封装基础的fetch请求
const baseFetch = <T>(url: string, fetchOptions: FetchOptionType): Promise<T> => {
  // 合并默认参数和传入参数
  const options: typeof baseFetchOptions & FetchOptionType = Object.assign(
    {},
    baseFetchOptions,
    fetchOptions,
  )

  // 将Local Storage中的Access Token添加到Authorization请求头中
  const { credential, clear: clearCredential } = useCredentialStore()
  const access_token = credential.access_token
  if (access_token) {
    options.headers.set('Authorization', `Bearer ${access_token}`)
  }

  // 拼接URL
  let urlWithPrefix = `${apiPrefix}${url.startsWith('/') ? url : `/${url}`}`

  // 解构出对应的请求方法、params、body参数
  const { method, params, body } = options

  // 如果请求方法是GET，并且传递了params参数，将params参数拼接至URL前缀
  if (method === 'GET' && params) {
    // 将params转化为键值对字符串数组：['key1=value1', 'key2=value2', ...]
    const paramsArray: string[] = []
    Object.keys(params).forEach((key) => {
      paramsArray.push(`${key}=${encodeURIComponent(params[key])}`)
    })

    // 将键值对字符串拼接至URL前缀
    if (urlWithPrefix.search(/\?/) === -1) {
      urlWithPrefix += `?${paramsArray.join('&')}`
    } else {
      urlWithPrefix += `&${paramsArray.join('&')}`
    }
  }

  // 删除实际fetch请求中不应该有的params参数
  if (params) {
    delete options.params
  }

  // 将body转为json字符串
  if (body) {
    options.body = JSON.stringify(body)
  }

  // 同时发起两个Promise（只返回先结束的）
  return Promise.race([
    // 使用定时器来检测是否超时
    new Promise((resolve, reject) => {
      setTimeout(() => {
        reject('接口已超时')
      }, TIME_OUT)
    }),
    // 发起一个正常请求
    new Promise((resolve, reject) => {
      globalThis
        .fetch(urlWithPrefix, options as RequestInit)
        .then(async (res) => {
          // HTTP层面的鉴权失败（服务器直接返回401状态码），清除凭证并跳转到登录页面
          if (res.status === 401) {
            clearCredential()
            await router.replace({ path: '/auth/login' })
            reject(new Error('用户未登录'))
            return
          }

          // 解析响应体为JSON（响应体可能不是JSON格式，例如错误页面）
          let json
          try {
            json = await res.json()
          } catch {
            Message.error('响应解析失败')
            reject(new Error('响应解析失败'))
            return
          }

          if (json.code === httpCode.success) {
            resolve(json)
          } else if (json.code === httpCode.unauthorized) {
            // 业务层面的鉴权失败，清除凭证并跳转到登录页面
            clearCredential()
            await router.replace({ path: '/auth/login' })
            reject(new Error(json.message))
          } else {
            Message.error(json.message)
            reject(new Error(json.message))
          }
        })
        .catch((err) => {
          Message.error(err.message)
          reject(err)
        })
    }),
  ]) as Promise<T>
}

// 封装基于POST的SSE(流式事件响应)请求
export const ssePost = async (
  url: string,
  fetchOptions: FetchOptionType,
  onData: (data: { [key: string]: any }) => void,
) => {
  // 组装基础fetch请求配置
  const options = Object.assign({}, baseFetchOptions, { method: 'POST' }, fetchOptions)

  // 将Local Storage中的Access Token添加到Authorization请求头中
  const { credential, clear: clearCredential } = useCredentialStore()
  const access_token = credential.access_token
  if (access_token) {
    options.headers.set('Authorization', `Bearer ${access_token}`)
  }

  // 拼接URL
  const urlWithPrefix = `${apiPrefix}${url.startsWith('/') ? url : `/${url}`}`

  // 解构出body参数
  const { body } = fetchOptions

  // 将body转为json字符串
  if (body) {
    options.body = JSON.stringify(body)
  }

  // 发起fetch请求，并处理流式事件响应
  const response = await globalThis.fetch(urlWithPrefix, options as RequestInit)

  // HTTP层面的鉴权失败（服务器直接返回401状态码），清除凭证并跳转到登录页面
  if (response.status === 401) {
    clearCredential()
    await router.replace({ path: '/auth/login' })
    throw new Error('用户未登录')
  }

  return handleStream(response, onData)
}

const handleStream = async (
  response: Response,
  onData: (data: { [key: string]: any }) => void,
): Promise<void> => {
  if (!response.ok) {
    throw new Error('网络请求失败')
  }

  // 构建Reader和Decoder
  const reader = response.body?.getReader()
  const decoder = new TextDecoder('utf-8')

  // 响应体为空时，直接结束
  if (!reader) {
    return
  }

  let buffer = ''

  // 循环读取流式事件响应数据，直到响应结束
  while (true) {
    const result = await reader.read()
    if (result.done) {
      return
    }

    buffer += decoder.decode(result.value, { stream: true })
    const lines = buffer.split('\n')

    let event = ''
    let data = ''

    try {
      lines.forEach((line) => {
        line = line.trim()
        if (line.startsWith('event:')) {
          event = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          data = line.slice(5).trim()
        }

        if (line === '') {
          if (event !== '' && data !== '') {
            onData({
              event: event,
              data: JSON.parse(data),
            })
            event = ''
            data = ''
          }
        }
      })
      buffer = lines.pop() || ''
    } catch {
      // 解析失败则停止读取，避免后续数据错乱
      return
    }
  }
}

export const upload = <T>(url: string, options: any = {}): Promise<T> => {
  // 拼接URL
  const urlWithPrefix = `${apiPrefix}${url.startsWith('/') ? url : `/${url}`}`

  // 组装XHR请求配置信息
  const defaultOptions = {
    method: 'POST',
    url: urlWithPrefix,
    headers: {},
    data: {},
  }
  options = {
    ...defaultOptions,
    ...options,
    headers: { ...defaultOptions.headers, ...options.headers },
  }

  // 将Local Storage中的Access Token添加到Authorization请求头中
  const { credential, clear: clearCredential } = useCredentialStore()
  const access_token = credential.access_token
  if (access_token) {
    options.headers['Authorization'] = `Bearer ${access_token}`
  }

  // 构建Promise并使用XHR完成上传
  return new Promise((resolve, reject) => {
    // 创建XHR服务
    const xhr = new XMLHttpRequest()

    // 初始化XHR请求
    xhr.open(options.method, options.url)
    for (const key in options.headers) {
      xhr.setRequestHeader(key, options.headers[key])
    }

    // 设置XHR响应格式
    xhr.withCredentials = true
    xhr.responseType = 'json'

    // 监听XHR请求状态变化
    xhr.onreadystatechange = async () => {
      // 判断XHR状态
      if (xhr.readyState === XMLHttpRequest.DONE) {
        if (xhr.status === 401) {
          // HTTP层面的鉴权失败（服务器直接返回401状态码），清除凭证并跳转到登录页面
          clearCredential()
          await router.replace({ path: '/auth/login' })
          reject(new Error('用户未登录'))
        } else if (xhr.status === 200) {
          const response = xhr.response
          if (response.code === httpCode.success) {
            resolve(response)
          } else if (response.code === httpCode.unauthorized) {
            // 业务层面的鉴权失败，清除凭证并跳转到登录页面
            clearCredential()
            await router.replace({ path: '/auth/login' })
            reject(new Error(response.message))
          } else {
            reject(xhr.response)
          }
        } else {
          reject(xhr)
        }
      }
    }

    // 监听XHR进度
    xhr.upload.onprogress = options.onprogress

    // 发送XHR请求
    xhr.send(options.data)
  })
}

export const request = <T>(url: string, options = {}) => {
  return baseFetch<T>(url, options)
}

export const get = <T>(url: string, options = {}) => {
  return request<T>(url, Object.assign({}, options, { method: 'GET' }))
}

export const post = <T>(url: string, options = {}) => {
  return request<T>(url, Object.assign({}, options, { method: 'POST' }))
}
